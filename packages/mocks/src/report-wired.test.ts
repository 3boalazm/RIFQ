import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";

/**
 * The report and share mocks as the browser gets them (ARENA-011, contract 0.14.0-draft): the
 * same gates, codes and shapes as the API, shared reads without a session, grants in memory only.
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
) as {
  components: { schemas: Record<string, unknown> };
};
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
    headers: response.headers,
    body: (await response.json().catch(() => null)) as Record<string, unknown>,
  };
};
/** A shared read sends no session header at all (msw/node has no cookie jar for fetch anyway). */
const shared = async (body: unknown, raw?: string) => {
  const response = await fetch(url("/shared/report"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json().catch(() => null)) as Record<string, unknown>,
  };
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

async function participant(options: HandlerOptions, accept = true) {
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

describe("wired report and share mocks (ARENA-011)", () => {
  it("answers the empty report shape with no-store before any record", async () => {
    await participant({});
    const res = await send("GET", "/participant/report");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    conforms("TherapistReport", res.body);
    expect(res.body).toMatchObject({
      profile: null,
      scoreHistory: [],
      timeZone: null,
      experimental: true,
    });
  });

  it("creates a link once, serves it without a session, and answers one 404 after revoke", async () => {
    await participant({});
    const created = await send("POST", "/participant/report/shares", { expiresInDays: 7 });
    expect(created.status).toBe(201);
    expect(created.headers.get("referrer-policy")).toBe("no-referrer");
    conforms("ReportShareCreated", created.body);
    const token = created.body.token as string;

    const list = await send("GET", "/participant/report/shares");
    conforms("ReportShareList", list.body);
    expect(JSON.stringify(list.body)).not.toContain(token);

    const read = await shared({ token });
    expect(read.status).toBe(200);
    expect(read.headers.get("referrer-policy")).toBe("no-referrer");
    conforms("SharedReport", read.body);
    expect(
      (
        (await send("GET", "/participant/report/shares")).body.shares as { accessCount: number }[]
      )[0]!.accessCount,
    ).toBe(1);

    expect(
      (await send("DELETE", `/participant/report/shares/${created.body.shareId as string}`)).status,
    ).toBe(200);
    const gone = await shared({ token });
    const unknown = await shared({ token: "A".repeat(43) });
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual(unknown.body);
    expect(gone.body.code).toBe("SHARE_NOT_AVAILABLE");
    const malformed = await shared(null, '{"token":');
    expect(malformed.status).toBe(400);
    expect(JSON.stringify(malformed.body)).not.toContain('token":');
  });

  it("refuses a sixth active link and lifetimes outside 1/7/14/30", async () => {
    await participant({});
    for (let i = 0; i < 5; i += 1)
      expect((await send("POST", "/participant/report/shares", { expiresInDays: 1 })).status).toBe(
        201,
      );
    const sixth = await send("POST", "/participant/report/shares", { expiresInDays: 1 });
    expect(sixth.status).toBe(409);
    expect(sixth.body.code).toBe("SHARE_LIMIT_REACHED");
    expect(
      (await send("POST", "/participant/report/shares", { expiresInDays: 90 })).body.detail,
    ).toBe("invalid: /expiresInDays");
  });

  it("with the notice pending: the report and create answer 409, list and revoke do not", async () => {
    await participant({}, false);
    expect((await send("GET", "/participant/report")).body.code).toBe("CONSENT_VERSION_STALE");
    expect((await send("POST", "/participant/report/shares", { expiresInDays: 7 })).status).toBe(
      409,
    );
    expect((await send("GET", "/participant/report/shares")).status).toBe(200);
    expect((await send("DELETE", `/participant/report/shares/${crypto.randomUUID()}`)).status).toBe(
      404,
    );
  });

  it("a create held across a sign-out and sign-in to the same account stores nothing (#43 binding)", async () => {
    await participant({});
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => {
          controller.enqueue(new TextEncoder().encode('{"expiresInDays":7}'));
          controller.close();
        };
      },
    });
    const held = fetch(url("/participant/report/shares"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await send("POST", "/auth/logout")).status).toBe(204);
    expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
    finish();
    expect((await held).status).toBe(401);
    expect((await send("GET", "/participant/report/shares")).body.shares).toEqual([]);
  });
});
