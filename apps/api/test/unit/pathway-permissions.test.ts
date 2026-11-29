import { describe, expect, it } from "vitest";
import { PathwayService, type PathwayOperation } from "../../src/review/pathway.service";
import type { AuditService } from "../../src/audit/audit.service";
import { ProblemError } from "../../src/common/problem";

/**
 * Review finding 3: the closed allow-list from data-model §5, checked operation by operation.
 * Table-driven on purpose — the list is the specification, so a new operation cannot slip into
 * (or out of) REFERRAL_ACTIVE without a line here changing.
 */
const service = new PathwayService({ record: async () => {} } as unknown as AuditService);

/** Allowed while the subject is under referral, with the reason from §5. */
const PERMITTED: [PathwayOperation, string][] = [
  ["result.read", "reading the referral text"],
  ["result.write", "evaluating a new attempt (stored, no plan)"],
  ["attempt.start", "reassessment while referral is active"],
  ["emergency.report", "the emergency action"],
  ["tracking.write", "daily tracking and slips"],
  ["report.read", "the clinician report and its sharing"],
  ["comment.create", "reviewer work on mock cases"],
  ["comment.read", "reviewer work on mock cases"],
];

const DENIED: [PathwayOperation, string][] = [
  ["plan.read", "a self-guided plan is withheld entirely"],
  ["plan.mutate", "creating items, advancing a stage, self-guided recommendations"],
  ["exercise.start", "ordinary exercises belong to the self-guided plan"],
];

describe("pathway allow-list (data-model §5)", () => {
  it.each(PERMITTED)("allows %s while REFERRAL_ACTIVE (%s)", (operation) => {
    expect(() => service.assertAllowed("REFERRAL_ACTIVE", operation)).not.toThrow();
  });

  it.each(DENIED)("denies %s while REFERRAL_ACTIVE (%s)", (operation) => {
    expect(() => service.assertAllowed("REFERRAL_ACTIVE", operation)).toThrowError(
      expect.objectContaining({ problem: expect.objectContaining({ code: "PATHWAY_REFERRAL_ACTIVE" }) }),
    );
  });

  it("denies a plan operation with the documented 409 PATHWAY_REFERRAL_ACTIVE", () => {
    try {
      service.assertAllowed("REFERRAL_ACTIVE", "plan.mutate");
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemError);
      const problem = error as ProblemError;
      expect(problem.getStatus()).toBe(409);
      expect(problem.problem.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    }
  });

  it("allows every operation while SELF_GUIDED", () => {
    for (const [operation] of [...PERMITTED, ...DENIED]) {
      expect(() => service.assertAllowed("SELF_GUIDED", operation)).not.toThrow();
    }
  });

  it("keeps the emergency action separate from ordinary exercises", () => {
    // The split is the point: disabling exercises must never disable the emergency action.
    expect(() => service.assertAllowed("REFERRAL_ACTIVE", "emergency.report")).not.toThrow();
    expect(() => service.assertAllowed("REFERRAL_ACTIVE", "exercise.start")).toThrow();
  });
});
