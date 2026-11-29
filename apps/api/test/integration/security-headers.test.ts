import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { bootApp, resetDatabase } from "./harness";
import { API_SECURITY_HEADERS } from "../../src/common/security-headers";
import { DeletionReconciler } from "../../src/privacy/reconciler";

/**
 * ARENA-012b: every API answer carries the security headers — success, problem, the shared-report
 * reads (served before the session middleware) and the readiness gate's 503 (served before
 * everything). One assertion per header, so a dropped header names itself.
 */
let app: INestApplication;

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});
afterAll(async () => {
  await app?.close();
});

const expectAll = (headers: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
    expect(headers[name.toLowerCase()], name).toBe(value);
  }
};

describe("API security headers", () => {
  it("each header has its exact policy", () => {
    expect(API_SECURITY_HEADERS["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(API_SECURITY_HEADERS["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(API_SECURITY_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(API_SECURITY_HEADERS["Referrer-Policy"]).toBe("no-referrer");
    expect(API_SECURITY_HEADERS["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(API_SECURITY_HEADERS["Cross-Origin-Resource-Policy"]).toBe("same-origin");
    expect(API_SECURITY_HEADERS["Permissions-Policy"]).toContain("camera=()");
    // HSTS belongs to the TLS proxy, not the API behind it.
    expect(Object.keys(API_SECURITY_HEADERS)).not.toContain("Strict-Transport-Security");
  });

  it("on a success (health live)", async () => {
    const res = await request(app.getHttpServer()).get("/api/health/live");
    expect(res.status).toBe(200);
    expectAll(res.headers);
  });

  it("on a problem (401 without a session)", async () => {
    const res = await request(app.getHttpServer()).get("/api/me");
    expect(res.status).toBe(401);
    expectAll(res.headers);
  });

  it("on the shared report read (before the session middleware)", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/shared/report")
      .send({ token: "A".repeat(43) });
    expect([403, 404]).toContain(res.status);
    expectAll(res.headers);
  });

  it("on the readiness gate's 503", async () => {
    const reconciler = app.get(DeletionReconciler);
    const spy = vi.spyOn(reconciler, "ready", "get").mockReturnValue(false);
    try {
      const res = await request(app.getHttpServer()).get("/api/me");
      expect(res.status).toBe(503);
      expectAll(res.headers);
    } finally {
      spy.mockRestore();
    }
  });

  it("main.ts installs the headers before every other middleware (the harness mirrors it)", () => {
    const main = readFileSync(path.join(__dirname, "..", "..", "src", "main.ts"), "utf8");
    const uses = [...main.matchAll(/app\.use\((\w+)/g)].map((m) => m[1]);
    expect(uses[0]).toBe("securityHeaders");
  });
});
