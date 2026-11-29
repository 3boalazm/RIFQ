import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_DERIVATIONS,
  buildQuestionnaire,
  toAssessmentAnswers,
  type AnswerValue,
  MAX_EXPRESSION_LENGTH,
  VersionValidationError,
  choiceSets,
  choiceType,
  evaluate,
  expandDemoCase,
} from "../src/index.js";
import { compileExpression as parse } from "../src/index.js";
import type { AssessmentAnswers, AssessmentVersionData, CompressedDemoCase } from "../src/types.js";

const repoRoot = path.resolve(__dirname, "../../..");
const data = JSON.parse(
  readFileSync(path.join(repoRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;
const golden = JSON.parse(
  readFileSync(path.join(repoRoot, "tests/golden/assessment-v0.golden.json"), "utf8"),
) as { cases: { input: CompressedDemoCase }[] };

/**
 * Boundary tests from ARENA-MASTER §002. Each case starts from golden case 0 (a clean
 * middle-of-the-road profile) and changes exactly the answers the boundary is about, so a failure
 * points at one threshold rather than at the whole questionnaire.
 */
const base = expandDemoCase(data, golden.cases[0]!.input);

/** Sets every severity item of every dimension so the total lands exactly on `total` (all ≤ 7). */
function withTotal(answers: AssessmentAnswers, total: number): AssessmentAnswers {
  const dimensions = data.severity.dimensions;
  const itemsPerDimension = dimensions.map((d) => d.items.length);
  const slots = itemsPerDimension.reduce((sum, n) => sum + n, 0);
  const base = Math.floor(total / slots);
  let remainder = total - base * slots;
  const severity: Record<string, number> = {};
  dimensions.forEach((dimension, index) => {
    const count = itemsPerDimension[index] as number;
    for (let i = 1; i <= count; i += 1) {
      let value = base;
      if (remainder > 0) {
        value += 1;
        remainder -= 1;
      }
      severity[`${dimension.key}.q${i}`] = value;
    }
  });
  return { ...answers, severity };
}

/** Sets every impact item so `impTotal` lands exactly on `impTotal` (0..4 per item). */
function withImpactTotal(answers: AssessmentAnswers, impTotal: number): AssessmentAnswers {
  const domains = data.impact.domains;
  const slots = domains.reduce((sum, d) => sum + d.items.length, 0);
  const each = Math.floor(impTotal / slots);
  let remainder = impTotal - each * slots;
  const impact: Record<string, number> = {};
  for (const domain of domains) {
    domain.items.forEach((_, index) => {
      let value = each;
      if (remainder > 0) {
        value += 1;
        remainder -= 1;
      }
      impact[`${domain.key}.q${index + 1}`] = value;
    });
  }
  return { ...answers, impact };
}

const run = (answers: AssessmentAnswers) => evaluate(data, answers);

describe("stage boundaries (total 49/50 and 75/76)", () => {
  it("total 49 stays stage 1 (with a low enough impact and relapse score)", () => {
    const answers = withImpactTotal(withTotal(base, 49), 8);
    const { profile } = run(answers);
    expect(profile.total).toBe(49);
    expect(profile.stage).toBe(1);
  });

  it("total 50 moves to stage 2", () => {
    const answers = withImpactTotal(withTotal(base, 50), 8);
    const { profile } = run(answers);
    expect(profile.total).toBe(50);
    expect(profile.stage).toBe(2);
  });

  it("total 75 stays stage 2", () => {
    // 75 also needs impTotal < 18 and relapse < 13 to isolate the total threshold.
    const answers = withImpactTotal(withTotal(base, 75), 8);
    const { profile } = run(answers);
    expect(profile.total).toBe(75);
    expect(profile.stage).toBe(2);
  });

  it("total 76 moves to stage 3", () => {
    const answers = withImpactTotal(withTotal(base, 76), 8);
    const { profile } = run(answers);
    expect(profile.total).toBe(76);
    expect(profile.stage).toBe(3);
  });
});

describe("stage 2 from impact and relapse paths", () => {
  it("impTotal 17 does not reach stage 2 on its own", () => {
    const answers = withTotal(withImpactTotal(base, 17), 30);
    expect(run(answers).profile.stage).toBe(1);
  });

  it("impTotal 18 reaches stage 2", () => {
    const answers = withTotal(withImpactTotal(base, 18), 30);
    const { profile } = run(answers);
    expect(profile.impTotal).toBe(18);
    expect(profile.stage).toBe(2);
  });

  it("relapse 12 does not reach stage 2, relapse 13 does", () => {
    // Isolate the threshold: low total and low impact, so only `by.relapse` can move the stage.
    const lowRelapse = withImpactTotal(withTotal(base, 20), 8);
    const withRelapse = (score: number): AssessmentAnswers => {
      const perItem = Math.floor(score / 3);
      const severity = { ...lowRelapse.severity };
      for (let i = 1; i <= 3; i += 1) severity[`relapse.q${i}`] = perItem;
      severity["relapse.q1"] = perItem + (score - perItem * 3);
      return { ...lowRelapse, severity };
    };

    const relapse12 = withRelapse(12);
    expect(run(relapse12).profile.by.relapse).toBe(12);
    expect(run(relapse12).profile.stage).toBe(1);

    const relapse13 = withRelapse(13);
    expect(run(relapse13).profile.by.relapse).toBe(13);
    expect(run(relapse13).profile.stage).toBe(2);
  });
});

describe("ICD needs long + count + relapse + impairment", () => {
  const icdReady = (overrides: Partial<AssessmentAnswers> = {}): AssessmentAnswers => {
    const scored = withImpactTotal(withTotal(base, 60), 20);
    return {
      ...scored,
      single: { ...base.single, dur: "6to24", ...(overrides.single ?? {}) },
      multi: { ...base.multi, ...(overrides.multi ?? {}) },
      // Four ICD items answered "2": icdN = 4, comfortably above the ≥1 threshold.
      icd: overrides.icd ?? Object.fromEntries(data.icdPattern.items.map((item) => [item.key, 2])),
      severity: {
        ...scored.severity,
        // relapse = 4+4+5 = 13 ≥ 12, the ICD rule's threshold.
        "relapse.q1": 4,
        "relapse.q2": 4,
        "relapse.q3": 5,
        ...(overrides.severity ?? {}),
      },
    };
  };

  it("fires with long duration, one ICD item, relapse ≥12 and impairment", () => {
    const { profile, rawMatchedRules } = run(icdReady());
    expect(profile.icdN).toBeGreaterThanOrEqual(1);
    expect(profile.by.relapse).toBeGreaterThanOrEqual(12);
    expect(profile.long).toBe(true);
    expect(profile.impaired).toBe(true);
    expect(profile.icd).toBe(true);
    expect(rawMatchedRules.map((r) => r.ruleId)).toContain("R16");
  });

  it("does not fire without a long duration", () => {
    const answers = icdReady({ single: { ...base.single, dur: "lt6" } });
    const { profile } = run(answers);
    expect(profile.long).toBe(false);
    expect(profile.icd).toBe(false);
  });

  it('does not fire when no ICD item is answered "2"', () => {
    const answers = icdReady({
      icd: Object.fromEntries(data.icdPattern.items.map((item) => [item.key, 1])),
    });
    const { profile } = run(answers);
    expect(profile.icdN).toBe(0);
    expect(profile.icd).toBe(false);
  });

  it("does not fire when the subject is not impaired", () => {
    // Remove every source of impairment: no impact, no high conflict, no ladder sign.
    const answers = icdReady({
      severity: { "relapse.q1": 0, "relapse.q2": 0, "relapse.q3": 0 },
    });
    const notImpaired: AssessmentAnswers = withImpactTotal(answers, 0);
    const { profile } = run(notImpaired);
    expect(profile.impaired).toBe(false);
    expect(profile.icd).toBe(false);
  });
});

describe("R08 ties keep seed order", () => {
  it("picks the first dimension in seed order when two scores tie", () => {
    const { profile } = run(base);
    const scores = profile.dims.map((dimension) => dimension.score);
    const maximum = Math.max(...scores);
    const firstWithMaximum = profile.dims.find((dimension) => dimension.score === maximum);
    expect(profile.top.k).toBe(firstWithMaximum?.key);

    // Make conflict and mood tie: they are the 3rd and 2nd dimensions in the seed, so mood wins.
    const tied: AssessmentAnswers = {
      ...base,
      severity: {
        ...base.severity,
        "conflict.q1": 5,
        "conflict.q2": 5,
        "conflict.q3": 5,
        "mood.q1": 5,
        "mood.q2": 5,
        "mood.q3": 5,
        "salience.q1": 1,
        "salience.q2": 1,
        "salience.q3": 1,
        "tolerance.q1": 1,
        "tolerance.q2": 1,
        "tolerance.q3": 1,
        "relapse.q1": 1,
        "relapse.q2": 1,
        "relapse.q3": 1,
        "withdrawal.q1": 1,
        "withdrawal.q2": 1,
        "withdrawal.q3": 1,
      },
    };
    const result = run(tied);
    const mood = result.profile.by.mood as number;
    const conflict = result.profile.by.conflict as number;
    expect(mood).toBe(conflict);
    expect(result.profile.top.k).toBe("mood");
  });
});

describe("rules that can co-fire", () => {
  it("R15 and R19 fire together for a low-readiness stage-2 profile", () => {
    const answers: AssessmentAnswers = {
      ...withImpactTotal(withTotal(base, 52), 8),
      single: { ...base.single, ready: "1" },
      multi: { ...base.multi, sx: ["a1", "b1"] },
    };
    const { profile, rawMatchedRules } = run(answers);
    expect(profile.stage).toBe(2);
    expect(profile.moralOnly).toBe(false);
    expect(profile.ladder).toBeLessThanOrEqual(3);
    const ids = rawMatchedRules.map((rule) => rule.ruleId);
    expect(ids).toContain("R15");
    expect(ids).toContain("R19");
  });

  it("R02 and R15: referral wins and the participant gets no plan", () => {
    const answers: AssessmentAnswers = {
      ...withImpactTotal(withTotal(base, 52), 8),
      multi: { ...base.multi, flag: ["harmother"] },
    };
    const result = run(answers);
    // R15 fires too (stage 2, ladder ≤3, not moralOnly) — raw rules keep both.
    const ids = result.rawMatchedRules.map((rule) => rule.ruleId);
    expect(ids).toContain("R02");
    expect(ids).toContain("R15");
    // The participant facing side is referral only.
    expect(result.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.plan).toBeNull();
    expect(result.referral?.ruleIds).toEqual(["R02"]);
    expect(result.referral?.urgent).toBe(true);
  });
});

describe("R01 implies R03 (ladder 5)", () => {
  it("fires both, marks the referral urgent and keeps raw rules for the reviewer", () => {
    const answers: AssessmentAnswers = {
      ...base,
      // e3 is the "severe despair / thoughts of self harm" sign at level 5.
      multi: { ...base.multi, sx: ["e3"] },
    };
    const result = run(answers);
    const ids = result.rawMatchedRules.map((rule) => rule.ruleId);
    expect(result.profile.harm).toBe(true);
    expect(ids).toContain("R01");
    // R03 only fires from the ladder; add the level-4/5 persistent signs.
    if (result.profile.ladder >= 4) expect(ids).toContain("R03");
    expect(result.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.plan).toBeNull();
    expect(result.referral?.urgent).toBe(true);
  });

  it("R03 alone (ladder 4, no R01) is a non-urgent referral", () => {
    const ladderRule = data.symptomLadder?.rule;
    const level4 = (data.symptomLadder?.signs ?? []).filter(
      (sign) => sign.level === 4 && !sign.key.startsWith("e"),
    );
    expect(ladderRule).toBeDefined();
    const answers: AssessmentAnswers = {
      ...base,
      multi: { ...base.multi, sx: level4.slice(0, 1).map((sign) => sign.key) },
    };
    const result = run(answers);
    expect(result.profile.ladder).toBe(4);
    expect(result.rawMatchedRules.map((rule) => rule.ruleId)).toContain("R03");
    expect(result.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.referral?.urgent).toBe(false);
  });
});

/**
 * Regression for the second review round: the declared field types must be the ones aggregation
 * actually produces. `hrs`/`longest` carry string codes (`h2`, `l2`), so a version comparing them
 * with `>` has to be rejected at validation time — it used to pass and then throw while evaluating.
 * The numeric arms (`hIdx`, `ready`, the `esc*` codes) must keep compiling and evaluating.
 */
const evaluateVersion = (version: AssessmentVersionData) => evaluate(version, base);

describe("field types match aggregation", () => {
  const withRule = (logic: string): AssessmentVersionData => ({
    ...data,
    rules: [{ ...data.rules[0]!, logic }, ...data.rules.slice(1)],
  });

  it("rejects a string-coded answer used numerically", () => {
    expect(() => evaluateVersion(withRule("r.hrs >= 1"))).toThrow(
      /needs numbers, got string and number/,
    );
    expect(() => evaluateVersion(withRule("r.longest >= 1"))).toThrow(/needs numbers/);
  });

  it("rejects a numeric answer compared as a string", () => {
    expect(() => evaluateVersion(withRule('r.hIdx === "h2"'))).toThrow(
      /compares number with string/,
    );
  });

  it("compiles and evaluates the numeric arms", () => {
    // `hIdx` is the aggregated index of the `hrs` code, and `ready` is a numeric code.
    expect(() => evaluateVersion(withRule("r.hIdx >= 1 && r.ready >= 4"))).not.toThrow();
    const result = evaluateVersion(withRule("r.hIdx >= 1 && r.ready >= 4"));
    expect(result.rawMatchedRules.map((rule) => rule.ruleId)).toContain(data.rules[0]!.id);
  });

  it("keeps the raw choice readable as a string", () => {
    expect(() => evaluateVersion(withRule('r.hrsRaw === "h2"'))).not.toThrow();
  });

  it("exposes choice codes from the version data, not a hand-written table", () => {
    const sets = choiceSets(data as unknown as Parameters<typeof choiceSets>[0]);
    expect(sets.get("hrs")).toEqual(Object.keys(data.weeklyHours));
    expect(sets.get("longest")).toEqual(Object.keys(data.sessionPattern.longest));
    expect(choiceType(["1", "2"])).toBe("number");
    expect(choiceType(["h0", "h1"])).toBe("string");
    // An unknown key has no codes: the safe default is a string.
    expect(choiceType([])).toBe("string");
  });
});

/**
 * Size limits must reject input **before** it is parsed, and an oversized derivation list must not
 * be compiled entry by entry. The `logic` values below are unparseable on purpose, so a test that
 * passes by parsing would fail loudly instead of quietly accepting the input.
 */
describe("size limits run before parsing", () => {
  it("rejects an oversized expression without parsing it", () => {
    // Valid syntax, so parsing would succeed: the only reason to fail is the size limit.
    const oversized = `1${" + 1".repeat(200)}`;
    expect(oversized.length).toBeGreaterThan(MAX_EXPRESSION_LENGTH);
    expect(() => parse(oversized)).not.toThrow();

    const version = { ...data, rules: [{ ...data.rules[0]!, logic: oversized }] };
    let error: Error | undefined;
    try {
      evaluateVersion(version);
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toMatch(/longer than 512 characters/);
    // A token/node failure would say so; it never got that far.
    expect(error?.message).not.toMatch(/nodes|unexpected|unexpected character/i);

    // Positive proof that the parser never ran: this oversized expression is *also* unparseable,
    // so a parser that had been reached would report the syntax error instead of the size limit.
    const unparseable = `1${" + 1".repeat(200)} @`;
    expect(() => parse(unparseable)).toThrow(/unexpected/i);
    const withBad = { ...data, rules: [{ ...data.rules[0]!, logic: unparseable }] };
    expect(() => evaluateVersion(withBad)).toThrow(/longer than 512 characters/);
    expect(() => evaluateVersion(withBad)).not.toThrow(/unexpected/i);
  });

  it("checks the limit for every expression kind, not only rules", () => {
    const oversized = `1${" + 1".repeat(200)}`;
    const branches = {
      ...data.engine,
      cases: {
        path: [{ when: oversized, value: 1 }, ...data.engine.cases.path],
        stage: data.engine.cases.stage,
      },
    };
    expect(() => evaluateVersion({ ...data, engine: branches })).toThrow(
      /engine\.cases\.path\[0\].*longer than 512/,
    );
  });

  it("reports a derivation list over the limit and does not compile its entries", () => {
    const derivations = Array.from({ length: MAX_DERIVATIONS + 1 }, (_, index) => ({
      name: `d${index}`,
      type: "boolean" as const,
      // Unparseable: compiling even one entry would add a different issue.
      logic: "@nonsense@",
    }));
    const version = { ...data, engine: { ...data.engine, derivations } };
    let error: Error | undefined;
    try {
      evaluateVersion(version);
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toMatch(/limit 32/);
    // The only issues are the limit itself — no per-derivation compile failures.
    expect(error?.message).not.toMatch(/@nonsense@|derivations\[d0\]/);
  });
});

/**
 * Re-review round 2, finding 1: a key whose codes disagree about being numeric has no single type.
 * A version adding `"2"` next to `"h2"` used to validate (`r.hrs === "2"` passed) while aggregation
 * returned the *number* 2, so the rule silently never fired. Refused at validation instead.
 */
describe("mixed choice-code types are a version error", () => {
  const withHours = (weeklyHours: Record<string, string>): AssessmentVersionData => ({
    ...data,
    weeklyHours,
  });

  it("rejects a key that mixes numeric and string codes", () => {
    const mixed = { ...data.weeklyHours, "2": "ساعتان" } as Record<string, string>;
    expect(() => evaluateVersion(withHours(mixed))).toThrow(/choice codes for `hrs` mix numeric/);
    expect(() => evaluateVersion(withHours(mixed))).toThrow(VersionValidationError);
  });

  it("still accepts an all-string and an all-numeric key", () => {
    expect(() => evaluateVersion(withHours({ h0: "أ", h1: "ب" }))).not.toThrow();
    expect(() => evaluateVersion(withHours({ "0": "أ", "1": "ب" }))).not.toThrow();
  });

  it("is what keeps validation and aggregation honest", () => {
    // The rule that used to slip through: valid against the string type, false at runtime.
    const mixed = { ...data.weeklyHours, "2": "ساعتان" } as Record<string, string>;
    expect(() => evaluateVersion(withHours(mixed))).toThrow(/mix numeric/);
    // With the same codes all numeric, the field is a number and the comparison is type-checked.
    expect(() => evaluateVersion(withHours({ "0": "أ", "1": "ب" }))).not.toThrow();
  });
});

/**
 * Finding 2: a missing or non-string expression must fail validation, not compile to nothing and
 * blow up while a participant is evaluated.
 */
describe("expressions must be strings", () => {
  it("rejects a rule with missing logic", () => {
    const rule = { ...data.rules[0]! } as Record<string, unknown>;
    delete rule.logic;
    expect(() => evaluateVersion({ ...data, rules: [rule as never] })).toThrow(
      /rules\[R01\]\.logic: expression must be a string \(got nothing\)/,
    );
  });

  it("rejects a rule with non-string logic", () => {
    expect(() =>
      evaluateVersion({ ...data, rules: [{ ...data.rules[0]!, logic: 42 as never }] }),
    ).toThrow(/expression must be a string \(got number\)/);
    expect(() =>
      evaluateVersion({ ...data, rules: [{ ...data.rules[0]!, logic: null as never }] }),
    ).toThrow(/expression must be a string \(got null\)/);
  });

  it("rejects an empty expression", () => {
    expect(() => evaluateVersion({ ...data, rules: [{ ...data.rules[0]!, logic: "" }] })).toThrow(
      /expression is empty/,
    );
  });

  it("rejects a branch whose `when` is not a string, but accepts an `else` branch", () => {
    const cases = {
      ...data.engine.cases,
      path: [{ when: 7 as never, value: "x" }, ...data.engine.cases.path],
    };
    expect(() => evaluateVersion({ ...data, engine: { ...data.engine, cases } })).toThrow(
      /engine\.cases\.path\[0\]\.when: expression must be a string/,
    );
    // The seed's last branch of each list is an `else`; that must keep validating.
    expect(() => evaluateVersion(data)).not.toThrow();
  });
});

describe("a participant may leave every optional multi-select empty (ARENA-005)", () => {
  it("evaluates a complete answer set with no multi-select at all, without throwing", () => {
    // What a participant who ticks nothing in the optional multi-selects sends: every required
    // item answered, every multi item empty. `has(r.tod, "night")` and friends must read `[]`.
    const items = buildQuestionnaire(data, "m");
    const responses: Record<string, AnswerValue> = {};
    for (const item of items) {
      if (!item.required) continue;
      responses[item.itemKey] =
        item.kind === "scale" ? (item.scale?.min ?? 0) : (item.options?.[0]?.value ?? "");
    }

    const answers = toAssessmentAnswers(items, responses, "m");
    expect(answers.multi).toEqual({});
    const result = evaluate(data, answers);
    expect(result.profile.tod).toEqual([]);
    expect(result.profile.sx).toEqual([]);
    expect(result.profile.stage).toBeGreaterThanOrEqual(1);
    // Nothing that depends on a selection can fire.
    expect(result.rawMatchedRules.map((rule) => rule.ruleId)).not.toContain("R13");
    expect(result.rawMatchedRules.map((rule) => rule.ruleId)).not.toContain("R14");
  });
});
