import { describe, expect, it } from "vitest";
import type { CaseResult, MatchedRule } from "@masaha/contracts";
import { toParticipantResult } from "../../src/review/result.service";

/**
 * The participant projection of a stored case result (ARENA-005a).
 *
 * The contract's `ParticipantResult` is `additionalProperties: false` on both variants and never
 * carries `rawMatchedRules`; these are the shape rules the integration tests then see over HTTP.
 */
const rule = (ruleId: string, activatesReferral: boolean): MatchedRule => ({
  ruleId,
  title: `title ${ruleId}`,
  advice: `advice ${ruleId}`,
  reason: { condition: "c", logic: "l", inputs: { total: 1 } },
  activatesReferral,
  approvalStatus: "experimental",
});

const result = (overrides: Partial<CaseResult> = {}): CaseResult => ({
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-v0",
  stage: 2,
  scores: { total: 60 },
  ladder: 2,
  distressSource: "dys",
  matchedRules: [rule("R08", false), rule("R03", true), rule("R14", false)],
  rawMatchedRules: [rule("R08", false), rule("R03", true), rule("R14", false)],
  plan: [{ phase: 2, title: "phase", items: [{ text: "t", source: "rule:R08" }] }],
  referral: null,
  pathwayState: "SELF_GUIDED",
  approvalStatus: "experimental",
  ...overrides,
});

/** A pinned-version fragment with the label sources (contract 0.8.0-draft). */
const version = {
  stages: { "1": ["ok", "stage one"], "2": ["warn", "stage two"], "3": ["crit", "stage three"] },
  distressSource: { dys: "distress dys", none: "distress none" },
  severity: { dimensions: [{ key: "mood", title: { m: "mood m", f: "mood f" } }] },
  impact: { domains: [{ key: "rel", title: "relationships" }] },
};

describe("toParticipantResult", () => {
  it("keeps the profile and the plan for a self-guided subject, and drops rawMatchedRules", () => {
    const participant = toParticipantResult(result(), version);
    expect(participant).toEqual({
      attemptId: "attempt-1",
      assessmentVersionId: "assessment-v0",
      stage: 2,
      scores: { total: 60 },
      labels: { stage: "stage two", distressSource: "distress dys", scores: {} },
      ladder: 2,
      distressSource: "dys",
      pathwayState: "SELF_GUIDED",
      matchedRules: [rule("R08", false), rule("R03", true), rule("R14", false)],
      plan: [{ phase: 2, title: "phase", items: [{ text: "t", source: "rule:R08" }] }],
      referral: null,
      approvalStatus: "experimental",
    });
    expect("rawMatchedRules" in participant).toBe(false);
  });

  it("sends the referral only once the subject is referred: no profile, no plan, referral rules only", () => {
    const referred = toParticipantResult(
      result({
        pathwayState: "REFERRAL_ACTIVE",
        plan: null,
        referral: { ruleIds: ["R03"], texts: ["advice R03"], urgent: false },
      }),
      version,
    );

    expect(Object.keys(referred).sort()).toEqual(
      [
        "approvalStatus",
        "assessmentVersionId",
        "attemptId",
        "matchedRules",
        "pathwayState",
        "plan",
        "referral",
      ].sort(),
    );
    expect(referred.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(referred.plan).toBeNull();
    expect("stage" in referred).toBe(false);
    expect("scores" in referred).toBe(false);
    expect("labels" in referred).toBe(false);
    expect("rawMatchedRules" in referred).toBe(false);
    // Only the rules the referral is based on; the self-guided recommendations are not sent.
    expect((referred as { matchedRules?: MatchedRule[] }).matchedRules).toEqual([rule("R03", true)]);
  });

  it("refuses to send a referral-active result that has no readable referral", () => {
    expect(() =>
      toParticipantResult(
        result({ pathwayState: "REFERRAL_ACTIVE", plan: null, referral: null }),
        version,
      ),
    ).toThrow(/without a readable referral/);
  });

  it("labels a self-guided result verbatim from the pinned version (contract 0.8.0-draft)", () => {
    const labelled = toParticipantResult(
      result({ stage: 3, distressSource: "none", scores: { mood: 18, "impact.rel": 6, total: 60, esc: 2 } }),
      version,
      "f",
    ) as { labels: unknown };
    // `{m, f}` wording resolves by the attempt's sex; totals/indices the version does not name get none.
    expect(labelled.labels).toEqual({
      stage: "stage three",
      distressSource: "distress none",
      scores: { mood: "mood f", "impact.rel": "relationships" },
    });
  });

  it("refuses a self-guided result whose stage has no name in the pinned version", () => {
    expect(() => toParticipantResult(result({ stage: 2 }), { ...version, stages: {} })).toThrow(
      /has no name in its pinned version/,
    );
  });
});
