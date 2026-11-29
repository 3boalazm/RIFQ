import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileVersion } from "./engine.js";
import { VersionValidationError } from "./errors.js";
import type { AssessmentVersionData } from "./types.js";

const seed = (): AssessmentVersionData =>
  JSON.parse(
    readFileSync(path.join(__dirname, "../../../data/assessment-v0.json"), "utf8"),
  ) as AssessmentVersionData;

/** Returns the validation messages a version produces (empty when it is accepted). */
const issuesFor = (mutate: (data: AssessmentVersionData) => void): string[] => {
  const data = seed();
  mutate(data);
  try {
    compileVersion(data);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(VersionValidationError);
    return (error as VersionValidationError).issues;
  }
};

const expectCaught = (mutate: (data: AssessmentVersionData) => void, fragment: string) => {
  const issues = issuesFor(mutate);
  expect(issues.length, `expected ${fragment} to be rejected`).toBeGreaterThan(0);
  expect(issues.join(" | ")).toContain(fragment);
};

describe("version schema validation (review finding 4)", () => {
  it("accepts the shipped v0 seed", () => {
    expect(issuesFor(() => {})).toEqual([]);
  });

  it("rejects an unknown field path", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = "r.harmm";
    }, 'unknown field "r.harmm"');
  });

  it("rejects a reference nested deeper than the profile allows", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = "r.by.conflict.x > 1";
    }, 'unsupported field path "r.by.conflict.x"');
  });

  it("rejects a non-boolean rule condition", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = "r.total";
    }, "expected a boolean, got number");
  });

  it("rejects an operator applied to the wrong operand type", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = 'r.total && r.sex === "m"';
    }, '"&&" needs booleans');
  });

  it("rejects equality across different types", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = "r.sex === 1";
    }, '"===" compares string with number');
  });

  it("rejects a derivation that reads a later derivation", () => {
    const [first, second] = seed().engine?.derivations ?? [];
    expect(first && second).toBeTruthy();
    expectCaught((data) => {
      // `path` is resolved after every derivation, so the first one cannot read it.
      data.engine!.derivations![0]!.logic = "r.path === 'dys'";
    }, 'unknown field "r.path"');
  });

  it("rejects a duplicate or engine-shadowing derivation name", () => {
    expectCaught((data) => {
      data.engine!.derivations!.push({ name: "total", logic: "1" });
    }, "collides with an engine field");
    expectCaught((data) => {
      const name = data.engine!.derivations![0]!.name;
      data.engine!.derivations!.push({ name, logic: "1" });
    }, "duplicate derivation name");
  });

  it("rejects has() over a non-array field", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = 'has(r.total, "x")';
    }, "has() needs an array field");
  });

  it("rejects an expression longer than the limit", () => {
    expectCaught((data) => {
      data.rules[0]!.logic = Array.from({ length: 200 }, () => "r.harm").join(" && ");
    }, "longer than");
  });

  it("rejects an expression with too many nodes", () => {
    // Parentheses add no node, so the case uses wide conditions: 32 `has(...)` terms stay under
    // the character limit (494) while needing 131 nodes.
    const padded = Array.from({ length: 33 }, () => 'has(r.ch,"a")').join("&&");
    expect(padded.length).toBeLessThanOrEqual(512);
    expectCaught((data) => {
      data.rules[0]!.logic = padded;
    }, "nodes, limit");
  });

  it("requires an explicit referral list and rejects unknown or duplicate ids", () => {
    expectCaught((data) => {
      delete (data.pathway as { referralRules?: string[] }).referralRules;
    }, "pathway.referralRules: required");
    expectCaught((data) => {
      data.pathway!.referralRules = ["R01", "R99"];
    }, '"R99" is not a rule in this version');
    expectCaught((data) => {
      data.pathway!.referralRules = ["R01", "R01"];
    }, "listed twice");
    expectCaught((data) => {
      data.pathway!.referralRules = [];
    }, "must not be empty");
  });

  it("requires urgent rules and keeps them inside the referral list", () => {
    expectCaught((data) => {
      delete (data.pathway as { urgentRules?: string[] }).urgentRules;
    }, "pathway.urgentRules: required");
    expectCaught((data) => {
      // R04 exists in the version but is not a referral rule.
      data.pathway!.urgentRules = ["R04"];
    }, '"R04" is not in pathway.referralRules');
  });

  it("requires a title-carrying base plan for every assembled phase", () => {
    expectCaught((data) => {
      delete data.basePlan!["2"];
    }, "basePlan.2: missing");
    expectCaught((data) => {
      delete data.planAssembly!.phases;
    }, "planAssembly.phases: required");
  });

  it("reports every problem at once instead of the first", () => {
    const issues = issuesFor((data) => {
      data.rules[0]!.logic = "r.harmm";
      data.rules[1]!.logic = "r.total";
      data.pathway!.referralRules = ["R99"];
    });
    expect(issues.length).toBeGreaterThanOrEqual(3);
    expect(issues.join(" | ")).toContain("r.harmm");
    expect(issues.join(" | ")).toContain("expected a boolean");
    expect(issues.join(" | ")).toContain("R99");
  });
});
