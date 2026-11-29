import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@masaha/contracts";
import { api } from "@/lib/api";
import {
  consentsPath,
  inProgressAttempt,
  isParticipantAccount,
  participantApi,
  participantHalt,
  safeNextPath,
} from "@/lib/participant";

const me = (roles: Me["roles"]): Me => ({
  accountId: "a",
  name: "n",
  roles,
  permissions: [],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
});

/**
 * The participant surface's own decisions, held to the contract's codes. The screens never branch on
 * an HTTP status alone: every 409/403 the 005 block defines carries a code, and each code has one
 * destination (addendum 1 and 3).
 */
describe("participant surface helpers", () => {
  it("treats an account with any staff role as staff and a `user` as a participant", () => {
    expect(isParticipantAccount(me(["user"]))).toBe(true);
    for (const role of ["owner", "admin", "clinical_approver", "reviewer"] as const) {
      expect(isParticipantAccount(me([role]))).toBe(false);
    }
    expect(isParticipantAccount(me(["user", "reviewer"]))).toBe(false);
    expect(isParticipantAccount(null)).toBe(false);
  });

  it("maps every typed refusal to its destination", () => {
    const halt = (status: number, code?: string) =>
      participantHalt({ type: "about:blank", title: "", status, ...(code ? { code } : {}) });
    expect(halt(403, "PARTICIPANT_SURFACE_DISABLED")).toBe("unavailable");
    expect(halt(403, "PARTICIPANT_ONLY")).toBe("staff");
    expect(halt(403, "UNDER_18")).toBe("under18");
    expect(halt(409, "ATTEMPT_CLOSED")).toBe("closed");
    expect(halt(409, "ATTEMPT_SUBMITTED")).toBe("submitted");
    expect(halt(409, "CONSENT_VERSION_STALE")).toBe("consent");
    expect(halt(409, "ATTEMPT_INCOMPLETE")).toBeNull();
    // 0.8: a start against a version published over is not a dead end — the gate is redrawn.
    expect(halt(409, "AUDIENCE_STALE")).toBe("audience");
    expect(halt(409, "ATTEMPT_NOT_SUBMITTED")).toBeNull();
    expect(halt(422, "ANSWER_REJECTED")).toBeNull();
    expect(halt(404)).toBeNull();
    expect(participantHalt(null)).toBeNull();
  });

  it("only ever returns a same-origin path from the consent round-trip", () => {
    expect(consentsPath("/participant/attempt/abc")).toBe(
      "/consents?next=%2Fparticipant%2Fattempt%2Fabc",
    );
    expect(safeNextPath("/participant/result", "/cases")).toBe("/participant/result");
    // An absolute URL or a protocol-relative one never survives the round-trip.
    expect(safeNextPath("https://example.invalid/x", "/cases")).toBe("/cases");
    expect(safeNextPath("//example.invalid/x", "/cases")).toBe("/cases");
    expect(safeNextPath(null, "/participant")).toBe("/participant");
  });

  it("resumes the newest in-progress attempt (its gate choice is the server's, not the client's)", () => {
    const base = {
      assessmentVersionId: "assessment-v0",
      startedAt: "2026-11-22T00:00:00.000Z",
      submittedAt: null,
      previousAttemptId: null,
      answeredItems: 0,
      totalItems: 59,
      isMock: false,
    };
    expect(
      inProgressAttempt([
        { ...base, attemptId: "b", status: "in_progress" },
        { ...base, attemptId: "a", status: "submitted" },
      ])?.attemptId,
    ).toBe("b");
    expect(inProgressAttempt([{ ...base, attemptId: "a", status: "submitted" }])).toBeUndefined();
  });
});

/**
 * The 0.8 wire: the client asks the paths the contract names and sends the body the start operation
 * requires. Nothing about the gate (an age band, a label, a code) is decided here.
 */
describe("participant transport (contract 0.8.0-draft)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("reads the gate and starts with the assessmentVersionId the gate rendered", async () => {
    const request = vi.spyOn(api, "request").mockResolvedValue({ assessmentVersionId: "v" });
    await participantApi.audience();
    expect(request).toHaveBeenLastCalledWith("/assessment/audience");

    await participantApi.start({ assessmentVersionId: "v", ageBand: "25-34", sex: "m" });
    expect(request).toHaveBeenLastCalledWith("/assessment/attempts", {
      method: "POST",
      body: { assessmentVersionId: "v", ageBand: "25-34", sex: "m" },
    });
  });

  it("saves answers with PUT and reads one attempt's result for the comparison", async () => {
    const request = vi.spyOn(api, "request").mockResolvedValue({});
    await participantApi.saveAnswers("a/1", [{ itemKey: "item", value: 2 }]);
    const [path, options] = request.mock.calls.at(-1)!;
    expect(path).toBe("/assessment/attempts/a%2F1/items");
    expect(options?.method).toBe("PUT");
    expect(options?.body).toEqual({ answers: [{ itemKey: "item", value: 2 }] });

    await participantApi.attemptResult("a/1");
    expect(request).toHaveBeenLastCalledWith("/assessment/attempts/a%2F1/result");
  });
});
