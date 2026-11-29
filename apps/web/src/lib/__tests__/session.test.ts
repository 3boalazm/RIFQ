import { describe, expect, it } from "vitest";
import { ApiError } from "@masaha/contracts";
import { isConsentGate, isForbidden, isSessionExpired, problemOf } from "@/lib/api";

/**
 * The screens branch on exactly these three API states; the classification lives in one module so
 * a 401 (no session), a 409 (consents pending) and a 403 (no permission) can never be conflated —
 * AT-01 checks each one separately.
 */
const error = (status: number, code?: string) =>
  new ApiError(status, {
    type: "about:blank",
    title: `HTTP ${status}`,
    status,
    ...(code ? { code } : {}),
  });

describe("API error classification", () => {
  it("recognises an expired session (401)", () => {
    expect(isSessionExpired(error(401))).toBe(true);
    expect(isSessionExpired(error(403))).toBe(false);
  });

  it("recognises the consent gate (409 CONSENT_VERSION_STALE)", () => {
    expect(isConsentGate(error(409, "CONSENT_VERSION_STALE"))).toBe(true);
    expect(isConsentGate(error(409))).toBe(false);
    expect(isConsentGate(error(503))).toBe(false);
  });

  it("recognises a permission refusal (403) and exposes the Problem", () => {
    expect(isForbidden(error(403, "PERMISSION_DENIED"))).toBe(true);
    expect(problemOf(error(403, "PERMISSION_DENIED"))?.code).toBe("PERMISSION_DENIED");
    expect(problemOf(new Error("network"))).toBeNull();
  });
});
