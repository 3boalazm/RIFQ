import { describe, expect, it } from "vitest";
import { ApiError, createClient, hasPermission, CSRF_HEADER, type Me } from "./index.js";

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: unknown } = {}) {
  return async (url: string, init?: unknown) => {
    seen.url = url;
    seen.init = init;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      headers: { get: () => "application/json" },
    };
  };
}

describe("contract client", () => {
  it("passes the CSRF header on mutating requests only", async () => {
    const seen: { url?: string; init?: unknown } = {};
    const client = createClient({
      baseUrl: "/api",
      fetch: fakeFetch(201, { ok: true }, seen),
      csrfToken: () => "csrf-token",
    });
    await client.consents.accept({
      consentKey: "mock_data_notice",
      textVersion: "1",
      accepted: true,
    });
    const headers = (seen.init as { headers: Record<string, string> }).headers;
    expect(headers[CSRF_HEADER]).toBe("csrf-token");
    expect(seen.url).toBe("/api/consents");
  });

  it("maps problem+json errors to ApiError", async () => {
    const client = createClient({
      baseUrl: "",
      fetch: fakeFetch(409, {
        type: "about:blank",
        title: "pathway referral active",
        status: 409,
        code: "PATHWAY_REFERRAL_ACTIVE",
      }),
    });
    await expect(client.review.result("a1")).rejects.toBeInstanceOf(ApiError);
    await expect(client.review.result("a1")).rejects.toMatchObject({
      status: 409,
      problem: { code: "PATHWAY_REFERRAL_ACTIVE" },
    });
  });

  it("keeps the item keys a typed problem names, and nothing that is not a key list", async () => {
    const refused = createClient({
      baseUrl: "",
      fetch: fakeFetch(422, {
        type: "about:blank",
        title: "answers rejected",
        status: 422,
        code: "ANSWER_REJECTED",
        items: ["severity.salience.q1", "multi.sx"],
      }),
    });
    await expect(refused.request("/assessment/attempts/a1/items")).rejects.toMatchObject({
      problem: { code: "ANSWER_REJECTED", items: ["severity.salience.q1", "multi.sx"] },
    });
    const malformed = createClient({
      baseUrl: "",
      fetch: fakeFetch(422, { title: "x", status: 422, items: [{ value: "typed text" }, 3] }),
    });
    const error = (await malformed.request("/x").catch((cause: unknown) => cause)) as ApiError;
    expect(error.problem).not.toHaveProperty("items");
  });

  it("treats an empty body as undefined", async () => {
    const client = createClient({ baseUrl: "", fetch: fakeFetch(204, "") });
    await expect(client.auth.logout()).resolves.toBeUndefined();
  });

  it("computes permissions strictly", () => {
    const me = { permissions: ["review.comment"] } as Pick<Me, "permissions">;
    expect(hasPermission(me, "review.comment")).toBe(true);
    expect(hasPermission(me, "content.approve")).toBe(false);
  });
});
