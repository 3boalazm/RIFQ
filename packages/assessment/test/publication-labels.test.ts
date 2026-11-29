import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONSENT_TEXTS,
  emittableStages,
  participantServingIssues,
  validateDocument,
} from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

/**
 * Publication validation for the labels contract 0.8.0-draft serves (GPT review of PR #23):
 * a self-guided result names its stage verbatim from the pinned version, and the audience always
 * carries the under-18 choice with its label. A version missing either must not publish — it would
 * otherwise fail only after a submit had committed, or build an audience response it cannot fill.
 * Whitespace-only wording counts as missing.
 */
const repoRoot = path.resolve(__dirname, "../../..");
const seed = JSON.parse(
  readFileSync(path.join(repoRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;

function draft(): AssessmentVersionData {
  const copy = structuredClone(seed) as AssessmentVersionData;
  copy.consents = structuredClone([...CONSENT_TEXTS]) as AssessmentVersionData["consents"];
  return copy;
}

const messages = (data: AssessmentVersionData) =>
  validateDocument(data as never).errors.map((error) => error.message);

describe("publication validation — labels served by contract 0.8.0-draft", () => {
  it("accepts the seed as it is", () => {
    expect(validateDocument(draft() as never).ok).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["whitespace-only", "   "],
    ["missing", undefined],
  ])("refuses a stage whose name is %s", (_label, name) => {
    const data = draft() as unknown as { stages: Record<string, unknown[]> };
    const stage = data.stages["2"] ?? [];
    data.stages["2"] = name === undefined ? [stage[0]] : [stage[0], name];
    expect(messages(data as unknown as AssessmentVersionData)).toContain("Stage 2 has no name");
  });

  it.each([
    ["removed together with under18", true],
    ["removed alone", false],
  ])("refuses a version whose under-18 label is %s", (_label, dropUnder18) => {
    const data = draft() as unknown as { audience: Record<string, unknown> };
    delete data.audience.under18Label;
    if (dropUnder18) delete data.audience.under18;
    expect(messages(data as unknown as AssessmentVersionData)).toContain(
      "Audience under-18 has no label",
    );
  });

  it("refuses a whitespace-only under-18 label", () => {
    const data = draft() as unknown as { audience: Record<string, unknown> };
    data.audience.under18Label = "  ";
    expect(messages(data as unknown as AssessmentVersionData)).toContain(
      "Audience under-18 has no label",
    );
  });

  it("checks every stage the engine can emit, including the implicit stage-1 fallback", () => {
    expect(emittableStages(draft()).sort()).toEqual(["1", "2", "3"]);

    // No explicit fallback branch: the engine still returns 1 when nothing matches.
    const data = draft() as unknown as {
      engine: { cases: { stage: Record<string, unknown>[] } };
      stages: Record<string, unknown[]>;
    };
    data.engine.cases.stage = data.engine.cases.stage.filter((branch) => "when" in branch);
    expect(emittableStages(data as unknown as AssessmentVersionData)).toContain("1");
    const stage1 = data.stages["1"] ?? [];
    data.stages["1"] = [stage1[0], "  "];
    expect(messages(data as unknown as AssessmentVersionData)).toContain("Stage 1 has no name");
    delete data.stages["1"];
    expect(messages(data as unknown as AssessmentVersionData)).toContain("Missing stage 1");
  });

  it("a conditional branch without a value emits stage 1", () => {
    const data = draft() as unknown as {
      engine: { cases: { stage: Record<string, unknown>[] } };
    };
    data.engine.cases.stage = [{ when: "r.total>=76", value: 3 }, { when: "r.icd" }, { value: 2 }];
    expect(emittableStages(data as unknown as AssessmentVersionData).sort()).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  it.each([
    ["ageBands", "25-34 ", "has a choice with surrounding whitespace"],
    ["sex", " m", "has a choice with surrounding whitespace"],
    ["ageBands", "18-24", "repeats a choice"],
  ])("refuses a noncanonical %s code (%j)", (field, code, message) => {
    const data = draft() as unknown as { audience: Record<string, unknown> };
    const codes = [...(data.audience[field] as string[])];
    if (message === "repeats a choice") codes.push(code);
    else codes[codes.length - 1] = code;
    data.audience[field] = codes;
    const labels = (field === "sex" ? "sexLabels" : "ageBandLabels") as string;
    (data.audience[labels] as Record<string, string>)[code] = "تسمية";
    expect(messages(data as unknown as AssessmentVersionData)).toContain(
      `Questionnaire gate ${field} ${message}`,
    );
  });

  it("the serving check passes the seed and flags the pre-questions legacy payload", () => {
    expect(participantServingIssues(draft())).toEqual([]);
    const legacy = JSON.parse(
      readFileSync(path.join(repoRoot, "tests/fixtures/assessment-v0-pre-questions.json"), "utf8"),
    ) as AssessmentVersionData;
    expect(participantServingIssues(legacy).length).toBeGreaterThan(0);
  });

  it("an unconditional valued branch does not end the search: the engine still falls back to 1", () => {
    // compileVersion drops a branch without a condition, so { value: 2 } never terminates.
    const data = draft() as unknown as {
      engine: { cases: { stage: Record<string, unknown>[] } };
      stages: Record<string, unknown[]>;
    };
    data.engine.cases.stage = [{ when: "r.total>=76||r.icd", value: 3 }, { value: 2 }];
    const stage1 = data.stages["1"] ?? [];
    data.stages["1"] = [stage1[0], ""];
    expect(emittableStages(data as unknown as AssessmentVersionData)).toContain("1");
    expect(messages(data as unknown as AssessmentVersionData)).toContain("Stage 1 has no name");
  });

  it.each([
    ["an empty object", {}],
    ["an object with neither m nor f", { ar: "استخدام خطِر" }],
    ["blank variants", { m: " ", f: "" }],
    ["a non-text variant", { m: 7 }],
  ])("refuses a stage name the result would render empty: %s", (_label, name) => {
    const data = draft() as unknown as { stages: Record<string, unknown[]> };
    const stage = data.stages["2"] ?? [];
    data.stages["2"] = [stage[0], name];
    expect(messages(data as unknown as AssessmentVersionData)).toContain("Stage 2 has no name");
  });

  it("accepts a one-variant stage name the resolver falls back to for both sexes", () => {
    const data = draft() as unknown as { stages: Record<string, unknown[]> };
    const stage = data.stages["2"] ?? [];
    data.stages["2"] = [stage[0], { f: "استخدام خطِر" }];
    expect(messages(data as unknown as AssessmentVersionData)).not.toContain("Stage 2 has no name");
  });

  it.each(["under-18", "UNDER-18", "Under-18"])(
    "refuses the reserved %s code in the adult age bands",
    (code) => {
      const data = draft() as unknown as { audience: Record<string, unknown> };
      data.audience.ageBands = [...(data.audience.ageBands as string[]), code];
      (data.audience.ageBandLabels as Record<string, string>)[code] = "أقل من 18";
      expect(messages(data as unknown as AssessmentVersionData)).toContain(
        "Questionnaire gate ageBands uses the reserved under-18 code",
      );
    },
  );
});

/** ARENA-007 / contract 0.10.0-draft: the tracking lists must be servable before publish or readiness. */
describe("participant-serving check: tracking triggers and channels", () => {
  type Lists = { triggers: Record<string, unknown>[]; channels: Record<string, unknown>[] };
  const tracking = (change: (data: Lists) => void) => {
    const data = draft() as unknown as Lists;
    change(data);
    return messages(data as unknown as AssessmentVersionData);
  };

  it("passes the seed lists", () => {
    expect(tracking(() => undefined).filter((m) => m.startsWith("Tracking"))).toEqual([]);
  });

  it.each([
    ["empty triggers", (d: Lists) => (d.triggers = []), "Tracking triggers must be non-empty for participant flow"],
    ["empty channels", (d: Lists) => (d.channels = []), "Tracking channels must be non-empty for participant flow"],
    ["a malformed key", (d: Lists) => (d.triggers[0]!.key = "Bad Key"), "Tracking trigger #0 key does not match TrackingKey"],
    ["a URL-like key", (d: Lists) => (d.channels[1]!.key = "https://x"), "Tracking channel #1 key does not match TrackingKey"],
    ["a duplicated key", (d: Lists) => (d.triggers[1]!.key = d.triggers[0]!.key), "Tracking trigger #1 key is duplicated"],
    ["a blank title", (d: Lists) => (d.channels[0]!.title = "  "), "Tracking channel #0 has a blank title"],
    ["a blank counterAction", (d: Lists) => (d.channels[2]!.counterAction = ""), "Tracking channel #2 has a blank counterAction"],
  ])("refuses %s, without echoing the key", (_what, change, message) => {
    const found = tracking(change);
    expect(found).toContain(message);
    expect(found.join(" ")).not.toContain("https://x");
  });
});
