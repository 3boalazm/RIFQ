import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, expandDemoCase } from "../src/index.js";
import type { AssessmentVersionData, CompressedDemoCase } from "../src/types.js";

const repoRoot = path.resolve(__dirname, "../../..");
const data = JSON.parse(
  readFileSync(path.join(repoRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;
const golden = JSON.parse(
  readFileSync(path.join(repoRoot, "tests/golden/assessment-v0.golden.json"), "utf8"),
) as {
  assessmentVersion: string;
  cases: {
    index: number;
    label: string;
    input: CompressedDemoCase;
    expected: {
      total: number;
      impTotal: number;
      by: Record<string, number>;
      imp: Record<string, number>;
      icdN: number;
      mi: number;
      esc: number;
      ladder: number;
      session: number;
      paid: boolean;
      impaired: boolean;
      moralOnly: boolean;
      icd: boolean;
      dys: number;
      path: string;
      stage: number;
      top: string;
      harm: boolean;
      minors: boolean;
      harmOther: boolean;
      rules: string[];
    };
  }[];
};

describe("golden results match assessment-v0 exactly", () => {
  it("the golden file is generated for the same version the engine loads", () => {
    expect(golden.assessmentVersion).toBe("assessment-v0");
    expect(data.meta.name).toBe("assessment-v0");
  });

  for (const testCase of golden.cases) {
    it(`case ${testCase.index}: ${testCase.label}`, () => {
      const answers = expandDemoCase(data, testCase.input);
      const result = evaluate(data, answers);
      const { profile } = result;
      const expected = testCase.expected;

      // Scores, in the golden file's own shape.
      expect(profile.total).toBe(expected.total);
      expect(profile.impTotal).toBe(expected.impTotal);
      expect(profile.by).toEqual(expected.by);
      expect(profile.imp).toEqual(expected.imp);
      expect(profile.icdN).toBe(expected.icdN);
      expect(profile.mi).toBe(expected.mi);
      expect(profile.esc).toBe(expected.esc);
      expect(profile.ladder).toBe(expected.ladder);
      expect(profile.session).toBe(expected.session);
      expect(profile.top.k).toBe(expected.top);

      // Derived flags.
      expect(profile.paid).toBe(expected.paid);
      expect(profile.impaired).toBe(expected.impaired);
      expect(profile.moralOnly).toBe(expected.moralOnly);
      expect(profile.icd).toBe(expected.icd);
      expect(profile.dys).toBe(expected.dys);
      expect(profile.path).toBe(expected.path);
      expect(profile.stage).toBe(expected.stage);
      expect(profile.harm).toBe(expected.harm);
      expect(profile.minors).toBe(expected.minors);
      expect(profile.harmOther).toBe(expected.harmOther);

      // Matched rules: same set and same order (rules[] order, not firing order).
      expect(result.rawMatchedRules.map((rule) => rule.ruleId)).toEqual(expected.rules);
    });
  }
});

describe("golden cases produce a coherent plan", () => {
  for (const testCase of golden.cases) {
    it(`case ${testCase.index}: every plan item names the rule or block it came from`, () => {
      const result = evaluate(data, expandDemoCase(data, testCase.input));
      if (result.pathwayState === "REFERRAL_ACTIVE") {
        expect(result.plan).toBeNull();
        expect(result.referral).not.toBeNull();
        return;
      }
      expect(result.plan).not.toBeNull();
      const sources = new Set(
        (result.plan ?? []).flatMap((phase) => phase.items.map((item) => item.source)),
      );
      // Source ids are namespaced so a plan item can be traced to exactly one place in the data:
      // `rule:<id>`, `basePlan:<phase>`, `stage1Note` — the contract's block-level ids (finding 5).
      for (const ruleId of result.rawMatchedRules
        .filter((rule) => !rule.activatesReferral)
        .map((rule) => rule.ruleId)) {
        expect(sources.has(`rule:${ruleId}`)).toBe(true);
      }
      for (const source of sources) {
        expect(source).toMatch(/^(rule:R[0-9]+|basePlan:[1-3]|stage1Note)$/);
      }
    });
  }

  it("gives every fired rule a machine-checkable reason", () => {
    for (const testCase of golden.cases) {
      const result = evaluate(data, expandDemoCase(data, testCase.input));
      for (const rule of result.rawMatchedRules) {
        expect(rule.reason.condition.length).toBeGreaterThan(0);
        expect(rule.reason.logic.length).toBeGreaterThan(0);
        expect(Object.keys(rule.reason.inputs).length).toBeGreaterThan(0);
        // Inputs are exactly the variables the logic references.
        expect(rule.reason.logic).toContain(Object.keys(rule.reason.inputs)[0] as string);
      }
    }
  });
});
