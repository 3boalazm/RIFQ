import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildQuestionnaire,
  expandDemoCase,
  evaluate,
  toAssessmentAnswers,
} from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

/**
 * Upgrade regression (GPT review): an attempt pinned to a seed written before the questions block
 * existed must keep serving and scoring `ready` exactly as main did — the rebuilt questionnaire
 * from the pinned payload must carry the ready item (a `single` choice, not a `scale`), and a
 * stored string answer for it must flow to the same evaluation main produced for the same answers.
 *
 * The fixture is main's `data/assessment-v0.json` at 74c1008, verbatim — the old seed carried no
 * `questions` block, and its `ready` codes came from the hard-coded set on main.
 */
const repoRoot = path.resolve(__dirname, "../../..");
const legacySeed = JSON.parse(
  readFileSync(
    path.join(repoRoot, "tests/fixtures/assessment-v0-pre-questions.json"),
    "utf8",
  ),
) as AssessmentVersionData;

describe("an attempt pinned to a pre-questions payload", () => {
  it("serves ready as a single choice with the main code space and no stem, exactly as main did", () => {
    const items = buildQuestionnaire(legacySeed, "m");
    const ready = items.find((item) => item.itemKey === "single.ready");
    expect(ready).toBeDefined();
    expect(ready?.kind).toBe("single");
    expect(ready?.options?.map((option) => option.value)).toEqual(["1", "2", "3", "4", "5"]);
    // Main never declared a stem for a choice the version does not write down (D33/D34).
    expect(ready?.text).toBe("");
    expect(ready?.required).toBe(true);
  });

  it("scores a stored string answer through the pinned builder identically to main", () => {
    const demoCase = legacySeed.demoCases?.[0];
    if (!demoCase) throw new Error("fixture demo case 0 missing");

    // What main produced for the same answers: the golden case 0, which pins the outcomes for
    // the same seed content (the migration changed only wording — same rules, same codes).
    const golden = JSON.parse(
      readFileSync(path.join(repoRoot, "tests/golden/assessment-v0.golden.json"), "utf8"),
    ) as { cases: { index: number; expected: { total: number; ladder: number; stage: number; path: string; rules: string[] } }[] };
    const case0 = golden.cases.find((entry) => entry.index === 0);
    if (!case0) throw new Error("golden case 0 missing");

    // The pinned client flow: per-item rows rebuilt from the item list, with ready as a string.
    const mainAnswers = expandDemoCase(legacySeed, demoCase);
    const items = buildQuestionnaire(legacySeed, "m");
    const responses = new Map<string, string | number | string[]>();
    for (const item of items) {
      const [section, ...rest] = item.itemKey.split(".");
      const key = rest.join(".");
      if (section === "severity") responses.set(item.itemKey, mainAnswers.severity[key]);
      else if (section === "impact") responses.set(item.itemKey, mainAnswers.impact[key]);
      else if (section === "icd") responses.set(item.itemKey, mainAnswers.icd[key]);
      else if (section === "moral") responses.set(item.itemKey, mainAnswers.moral[key]);
      else if (section === "single") {
        // ready and every other single answer keep their stored string form.
        if (typeof mainAnswers.single[key] === "string")
          responses.set(item.itemKey, mainAnswers.single[key]);
      } else if (section === "multi") {
        if (Array.isArray(mainAnswers.multi[key]))
          responses.set(item.itemKey, mainAnswers.multi[key]);
      }
    }

    // The stored answer for the pinned item must survive the replay in string form:
    expect(responses.get("single.ready")).toBe("4");

    const answers = toAssessmentAnswers(items, responses, "m");
    const result = evaluate(legacySeed, answers);

    // ready is read as the number main's engine coerced (profile numeric, raw kept).
    expect(result.profile.ready).toBe(4);
    expect(result.profile.readyRaw).toBe("4");
    // …and the result equals what main produced for the same answers — golden case 0.
    expect(result.profile.total).toBe(case0.expected.total);
    expect(result.profile.ladder).toBe(case0.expected.ladder);
    expect(result.profile.stage).toBe(case0.expected.stage);
    expect(result.profile.path).toBe(case0.expected.path);
    expect(result.rawMatchedRules.map((rule) => rule.ruleId)).toEqual(case0.expected.rules);
  });
});
