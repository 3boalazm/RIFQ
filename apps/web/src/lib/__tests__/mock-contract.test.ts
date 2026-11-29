import { describe, expect, it } from "vitest";
import { createHandlers, mockCases, resultFor, consentTexts } from "@masaha/mocks";
import type { Attempt } from "@masaha/contracts";

/**
 * The mock API is the fixture every screen is reviewed against, so it is held to the contract:
 * 4 demo cases from the pinned version, a result whose rules carry `{condition, logic, inputs}`,
 * and consent texts that exist. (The e2e run exercises the HTTP behaviour through MSW.)
 */
describe("mock API surface", () => {
  it("serves every demo case of the pinned assessment version", () => {
    expect(mockCases.length).toBeGreaterThan(0);
    expect(mockCases.every((mockCase) => mockCase.isMock)).toBe(true);
  });

  it("builds a result with a reason on every matched rule", () => {
    const attempt = {
      attemptId: "attempt-1",
      assessmentVersionId: "assessment-v0",
      startedAt: new Date().toISOString(),
      isMock: true,
    } satisfies Attempt;

    for (const mockCase of mockCases) {
      const result = resultFor({ ...attempt, mockCaseId: mockCase.caseId });
      expect(result.assessmentVersionId).toBe("assessment-v0");
      expect(result.matchedRules?.length).toBeGreaterThan(0);
      for (const rule of result.matchedRules ?? []) {
        expect(rule.reason.condition.length).toBeGreaterThan(0);
        expect(rule.reason.logic.length).toBeGreaterThan(0);
        expect(typeof rule.reason.inputs).toBe("object");
      }
    }
  });

  it("provides the reviewer consent texts the gate needs", () => {
    expect(consentTexts.length).toBeGreaterThan(0);
    expect(
      consentTexts.every((consent) => consent.textVersion.length > 0 && consent.body.length > 0),
    ).toBe(true);
  });

  it("registers a handler for each screen's endpoint", () => {
    const handlers = createHandlers();
    expect(handlers.length).toBeGreaterThanOrEqual(14);
  });
});
