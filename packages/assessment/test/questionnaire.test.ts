import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  QuestionnaireError,
  buildQuestionnaire,
  isAnswerValue,
  missingItemKeys,
  rejectedAnswerKeys,
  resolveWording,
  scaleBoundsFromProse,
  toAssessmentAnswers,
  evaluate,
  expandDemoCase,
  validateDocument,
} from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

/**
 * Item keys used by several cases, as constants: inline, `itemKey: SALIENCE` reads like
 * a credential to a secret scanner. They are the version's own item names, not secrets.
 */
const SALIENCE = "severity.salience.q1";
const SALIENCE_2 = "severity.salience.q2";
const NOPE_ITEM = "severity.nope.q1";

/**
 * The participant questionnaire (ARENA-005a). These are pure tests: what a version declares is what
 * a participant is asked, scale bounds are read from the version, and a whole answer batch is
 * rejected together.
 */
const repoRoot = path.resolve(__dirname, "../../..");
const data = JSON.parse(
  readFileSync(path.join(repoRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;

const items = buildQuestionnaire(data, "m");
const byKey = new Map(items.map((item) => [item.itemKey, item]));

describe("buildQuestionnaire over the seeded version", () => {
  it("asks every severity, impact, ICD and moral item with the version's own wording", () => {
    expect(items.filter((i) => i.section === "severity")).toHaveLength(18);
    expect(items.filter((i) => i.section === "impact")).toHaveLength(12);
    expect(items.filter((i) => i.section === "icd")).toHaveLength(4);
    expect(items.filter((i) => i.section === "moral")).toHaveLength(3);
    const first = byKey.get(SALIENCE);
    expect(first?.kind).toBe("scale");
    expect(first?.scale).toEqual({
      min: 1,
      max: 7,
      minLabel: "لم يحدث أبداً",
      maxLabel: "يحدث دائماً",
    });
    expect(first?.text).toBe(data.severity.dimensions[0]?.items[0]);
    expect(first?.required).toBe(true);
    expect(byKey.get("impact.psych.q1")?.scale).toEqual({ min: 0, max: 4 });
    expect(byKey.get("icd.i2")?.scale).toEqual({
      min: 0,
      max: 2,
      minLabel: "لا",
      maxLabel: "نعم، بوضوح",
    });
    expect(byKey.get("moral.q1")?.scale).toEqual({ min: 0, max: 4 });
    expect(byKey.get("icd.i2")?.text).toBe(data.icdPattern.items[1]?.text);
  });

  it("exposes the choice questions the version can describe, with its declared option labels", () => {
    const spend = byKey.get("single.spend");
    expect(spend?.kind).toBe("single");
    expect(spend?.options).toEqual(
      Object.entries(data.spending ?? {}).map(([value, label]) => ({ value, label })),
    );
    expect(byKey.get("single.hrs")?.options?.map((o) => o.value)).toEqual(
      Object.keys(data.weeklyHours ?? {}),
    );
    expect(byKey.get("multi.ch")?.options?.map((o) => o.value)).toEqual(
      (data.channels ?? []).map((c) => c.key),
    );
    expect(byKey.get("multi.sx")?.options?.map((o) => o.value)).toEqual(
      (data.symptomLadder?.signs ?? []).map((s) => s.key),
    );
    // The escalation section writes the three questions themselves.
    expect(byKey.get("single.esc1")?.text).toBe(data.escalation?.items[1]);
    // Multi-selects are optional; single answers must be given.
    expect(byKey.get("multi.ch")?.required).toBe(false);
    expect(byKey.get("single.mar")?.required).toBe(true);
  });

  it("wires the version's own wording for every choice question, stems and labels", () => {
    // The seed now declares the stems and option labels the prototype writes (D34). They are what
    // the client receives, verbatim — the builder has nothing to invent.
    expect(byKey.get("single.mar")?.text).toBe("الحالة الاجتماعية");
    expect(byKey.get("single.mar")?.options).toEqual([
      { value: "single", label: "أعزب / عزباء" },
      { value: "engaged", label: "خاطب / مخطوبة" },
      { value: "married", label: "متزوج / متزوجة" },
      { value: "divorced", label: "مطلق أو أرمل / مطلقة أو أرملة" },
    ]);
    expect(byKey.get("single.pk")?.text).toBe("هل يعلم شريك حياتك بالأمر؟");
    expect(byKey.get("single.goal")?.options).toEqual([
      { value: "abs", label: "الامتناع التام" },
      { value: "red", label: "تقليل الاستخدام" },
      { value: "unsure", label: "لست متأكداً" },
    ]);
    expect(byKey.get("single.att")?.options?.map((o) => o.value)).toEqual(["a0", "a1", "a2"]);
    expect(byKey.get("single.dur")?.options?.map((o) => o.value)).toEqual([
      "none",
      "lt6",
      "6to24",
      "gt24",
    ]);
    // The three escalation questions share their scale, exactly as the prototype writes them.
    expect(byKey.get("single.esc0")?.options).toEqual([
      { value: "0", label: "لا" },
      { value: "1", label: "إلى حد ما" },
      { value: "2", label: "نعم" },
    ]);
    expect(byKey.get("multi.ch")?.text).toBe("عبر أي القنوات تشاهد؟ (اختر كل ما ينطبق)");
    expect(byKey.get("multi.flag")?.text).toBe("هل ينطبق عليك أي مما يلي؟ (اختياري)");
    // `tod` (D33) — its question and labels are the version's own, verbatim, alongside the rest.
    expect(byKey.get("multi.tod")?.text).toBe("في أي وقت تحدث المشاهدة غالباً؟ (اختر كل ما ينطبق)");
    expect(byKey.get("multi.tod")?.options).toEqual([
      { value: "am", label: "الصباح" },
      { value: "work", label: "وقت العمل أو الدراسة" },
      { value: "eve", label: "المساء" },
      { value: "night", label: "آخر الليل في السرير" },
    ]);
    // The gate values are not questions.
    expect(byKey.has("single.sex")).toBe(false);
    expect(byKey.has("single.age")).toBe(false);
  });

  it("never invents wording for a question the version does not write", () => {
    // The builder reads what the version declares; nothing it leaves blank is filled in.
    // Strip the `questions` block: the items keep their codes from the seed's other label lists
    // (spend, ch), but every stem resolves to "" — no invented sentence, no guessed label.
    const unwritten = structuredClone(data) as Record<string, unknown>;
    delete unwritten.questions;
    const stripped = unwritten as unknown as AssessmentVersionData;
    expect(buildQuestionnaire(stripped, "m").find((i) => i.itemKey === "single.spend")?.text).toBe(
      "",
    );
    expect(buildQuestionnaire(stripped, "m").find((i) => i.itemKey === "multi.ch")?.text).toBe("");
  });

  it("is deterministic and keeps the sex variant out of the item key", () => {
    expect(buildQuestionnaire(data, "f").map((i) => i.itemKey)).toEqual(
      items.map((i) => i.itemKey),
    );
    expect(buildQuestionnaire(data, "f").map((i) => i.text)).toEqual(items.map((i) => i.text));
  });
});

describe("wording and scale bounds come from the data", () => {
  it("resolves {m, f} by sex and falls back to the string", () => {
    expect(resolveWording("سؤال", "f")).toBe("سؤال");
    expect(resolveWording({ m: "متزوج", f: "متزوجة" }, "m")).toBe("متزوج");
    expect(resolveWording({ m: "متزوج", f: "متزوجة" }, "f")).toBe("متزوجة");
    // Unknown/absent sex falls back to the masculine wording, never to an empty string.
    expect(resolveWording({ m: "متزوج", f: "متزوجة" }, undefined)).toBe("متزوج");
    expect(resolveWording(undefined, "f")).toBe("");
  });

  it("reads a range and a code list, and refuses prose that states neither", () => {
    expect(scaleBoundsFromProse("1-7 (never..always), past 6 months", "x")).toEqual({
      min: 1,
      max: 7,
    });
    expect(scaleBoundsFromProse("0-4", "x")).toEqual({ min: 0, max: 4 });
    expect(scaleBoundsFromProse("0 no / 1 sometimes / 2 clearly", "x")).toEqual({ min: 0, max: 2 });
    expect(() => scaleBoundsFromProse("never always", "severity.scale")).toThrow(
      QuestionnaireError,
    );
    expect(() => scaleBoundsFromProse(undefined, "severity.scale")).toThrow(/severity\.scale/);
  });

  it("uses a declared questionnaire verbatim when the version has one", () => {
    const declared = {
      ...data,
      questionnaire: {
        sections: [{ key: "one", title: "خطوة", itemKeys: ["single.mar"] }],
        items: [
          {
            itemKey: "single.mar",
            kind: "single" as const,
            text: { m: "Q-m", f: "Q-f" },
            options: [{ value: "single", label: { m: "أعزب", f: "عزباء" } }],
          },
          {
            itemKey: SALIENCE,
            kind: "scale" as const,
            text: "S",
            scale: { min: 1, max: 5, minLabel: "أبداً", maxLabel: "دائماً" },
          },
        ],
      },
    };
    const declaredItems = buildQuestionnaire(declared, "f");
    expect(declaredItems.map((i) => i.itemKey)).toEqual(["single.mar", SALIENCE]);
    expect(declaredItems[0]?.text).toBe("Q-f");
    expect(declaredItems[0]?.options).toEqual([{ value: "single", label: "عزباء" }]);
    expect(declaredItems[1]?.scale).toEqual({
      min: 1,
      max: 5,
      minLabel: "أبداً",
      maxLabel: "دائماً",
    });
  });

  it("refuses a declared questionnaire that is incomplete instead of topping it up", () => {
    expect(() => buildQuestionnaire({ ...data, questionnaire: { items: [] } }, "m")).toThrow(
      QuestionnaireError,
    );
    expect(() =>
      buildQuestionnaire(
        {
          ...data,
          questionnaire: {
            items: [{ itemKey: "single.mar", kind: "single", options: [] }],
          },
        },
        "m",
      ),
    ).toThrow(/no options/);
  });
});

describe("whole-batch answer validation", () => {
  const item = byKey.get("single.spend");
  const scale = byKey.get(SALIENCE);
  const multi = byKey.get("multi.ch");

  it("accepts exactly what each kind declares", () => {
    expect(isAnswerValue(item!, "sub")).toBe(true);
    expect(isAnswerValue(item!, "nope")).toBe(false);
    expect(isAnswerValue(scale!, 7)).toBe(true);
    expect(isAnswerValue(scale!, 0)).toBe(false);
    expect(isAnswerValue(scale!, 1.5)).toBe(false);
    expect(isAnswerValue(scale!, "7")).toBe(false);
    expect(isAnswerValue(multi!, ["tube", "live"])).toBe(true);
    expect(isAnswerValue(multi!, [] as string[])).toBe(true);
    expect(isAnswerValue(multi!, ["tube", "tube"])).toBe(false);
    expect(isAnswerValue(multi!, ["tube", "nope"])).toBe(false);
    expect(isAnswerValue(multi!, "tube")).toBe(false);
  });

  it("lists every rejected key of the batch, in request order and once each", () => {
    const rejected = rejectedAnswerKeys(items, [
      { itemKey: "single.spend", value: "sub" },
      { itemKey: "single.mar", value: "not-a-code" },
      { itemKey: "icd.i2", value: 9 },
      { itemKey: NOPE_ITEM, value: 3 },
      { itemKey: "icd.i2", value: 9 },
    ]);
    expect(rejected).toEqual(["single.mar", "icd.i2", NOPE_ITEM]);
  });

  it("names the required items still unanswered, in presentation order", () => {
    expect(missingItemKeys(items, [SALIENCE]).slice(0, 2)).toEqual([
      SALIENCE_2,
      "severity.salience.q3",
    ]);
    // A multi-select is optional: leaving it empty never blocks submit.
    expect(missingItemKeys([multi!], [])).toEqual([]);
  });
});

describe("answers map into the engine exactly as the demo cases do", () => {
  it("reproduces golden case 0 from per-item answers through toAssessmentAnswers", () => {
    const demoCase = (data.demoCases ?? [])[0]!;
    const expanded = expandDemoCase(data, demoCase);
    const responses: Record<string, number | string | string[]> = {};
    for (const [key, value] of Object.entries(expanded.severity))
      responses[`severity.${key}`] = value;
    for (const [key, value] of Object.entries(expanded.impact)) responses[`impact.${key}`] = value;
    for (const [key, value] of Object.entries(expanded.icd)) responses[`icd.${key}`] = value;
    for (const [key, value] of Object.entries(expanded.moral)) responses[`moral.${key}`] = value;
    for (const [key, value] of Object.entries(expanded.single ?? {})) {
      if (key === "age") continue; // the age band is a gate value, not an item
      responses[`single.${key}`] = value;
    }
    for (const [key, value] of Object.entries(expanded.multi ?? {})) {
      if (key === "tod") continue; // no declared code space in this version
      responses[`multi.${key}`] = value;
    }

    const answers = toAssessmentAnswers(items, responses, demoCase.sel.sex);
    const evaluated = evaluate(data, answers);
    expect(evaluated.profile.total).toBe(60);
    expect(evaluated.profile.stage).toBe(2);
    expect(evaluated.profile.path).toBe("dys");
    expect(evaluated.rawMatchedRules.map((rule) => rule.ruleId)).toEqual([
      "R08",
      "R11",
      "R13",
      "R14",
      "R15",
      "R18",
    ]);
  });

  it("keeps an empty answer set readable (the engine tolerates unanswered optional items)", () => {
    expect(toAssessmentAnswers(items, {}, "f")).toEqual({
      severity: {},
      impact: {},
      icd: {},
      moral: {},
      single: { sex: "f" },
      multi: {},
    });
  });
});

describe("validateDocument refuses a version the questionnaire cannot be built from", () => {
  const draft = () => structuredClone(data) as AssessmentVersionData;

  it("reports a declared scale item that carries no scale", () => {
    const bad = draft();
    // `kind: "scale"` with no `scale` — the shape that used to publish and then fail at start.
    bad.questionnaire = {
      items: [{ itemKey: SALIENCE, section: "severity", kind: "scale", text: "" }],
    } as AssessmentVersionData["questionnaire"];

    const result = validateDocument(bad);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        itemKey: "structure:questionnaire",
        message: expect.stringContaining("has no scale"),
      }),
    );
  });

  it("reports a choice item with no options, and an unreadable scale in the fallback sections", () => {
    const noOptions = draft();
    noOptions.questionnaire = {
      items: [{ itemKey: "single.mar", section: "single", kind: "single", text: "" }],
    } as AssessmentVersionData["questionnaire"];
    expect(validateDocument(noOptions).errors).toContainEqual(
      expect.objectContaining({ code: "INVALID_QUESTIONNAIRE" }),
    );

    const noScaleProse = draft();
    delete noScaleProse.severity.scale;
    expect(validateDocument(noScaleProse).errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("cannot read the scale bounds"),
      }),
    );
  });

  it("refuses every incomplete scale object, not just a missing one", () => {
    // `scale: {}` used to pass: the builder only checked that the object existed, so the published
    // version produced items without the contract-required `min`/`max`.
    const shapes: { name: string; scale?: Record<string, unknown>; message: string }[] = [
      { name: "no scale", message: "has no scale" },
      { name: "empty scale", scale: {}, message: "needs an integer scale min and max" },
      { name: "min above max", scale: { min: 5, max: 2 }, message: "above max" },
      { name: "fractional max", scale: { min: 0, max: 2.5 }, message: "needs an integer scale" },
      { name: "non-finite min", scale: { min: Number.NaN, max: 3 }, message: "needs an integer" },
      { name: "string bounds", scale: { min: "0", max: "4" }, message: "needs an integer" },
    ];
    for (const shape of shapes) {
      const bad = draft();
      bad.questionnaire = {
        items: [
          {
            itemKey: SALIENCE,
            section: "severity",
            kind: "scale",
            text: "",
            ...(shape.scale ? { scale: shape.scale } : {}),
          },
        ],
      } as unknown as AssessmentVersionData["questionnaire"];

      expect(
        validateDocument(bad).errors.some(
          (e) => e.code === "INVALID_QUESTIONNAIRE" && e.message.includes(shape.message),
        ),
        shape.name,
      ).toBe(true);
      // And the builder itself refuses it, so no surface can serve the item either.
      expect(() => buildQuestionnaire(bad, "m"), shape.name).toThrow(shape.message);
    }
  });

  it("refuses a version with empty text or option labels, for either sex both times", () => {
    // A version with empty participant wording must not publish (D34): the stem and the option
    // labels of every item are part of the document, so an empty one is a validation error.
    const emptyStem = structuredClone(data) as AssessmentVersionData;
    // The item keeps existing (spend's codes come from the `spending` map) but resolves to "".
    (emptyStem.questions as Record<string, { question: string }>).spend.question = "";
    expect(validateDocument(emptyStem).errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("single.spend"),
      }),
    );

    const emptyLabel = structuredClone(data) as AssessmentVersionData;
    (
      emptyLabel.questions as Record<string, { options?: { key: string; title: string }[] }>
    ).sup!.options![1]!.title = "";
    expect(validateDocument(emptyLabel).errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("single.sup"),
      }),
    );

    const emptyGate = structuredClone(data) as AssessmentVersionData;
    delete (emptyGate.audience as Record<string, unknown>).ageBandLabels;
    expect(validateDocument(emptyGate).errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("age band"),
      }),
    );
  });

  it("never reports a questionnaire problem for the seeded version, for either sex", () => {
    // The seed file carries no `consents` block (the API's seed payload adds them), so the document
    // as committed has other findings; what matters here is that the questionnaire itself is fine.
    expect(validateDocument(draft()).errors).not.toContainEqual(
      expect.objectContaining({ code: "INVALID_QUESTIONNAIRE" }),
    );
    expect(buildQuestionnaire(data, "m")).toEqual(buildQuestionnaire(data, "m"));
  });
});

describe("the ready item is a scale, not choices (GPT review)", () => {
  it("serves single.ready as a scale with the prototype bounds and the prototype stem", () => {
    const ready = byKey.get("single.ready");
    expect(ready).toBeDefined();
    expect(ready?.kind).toBe("scale");
    // The prototype (artifacts/prototype-v3/index.html:232) renders ready as a 1..5 likert.
    expect(ready?.scale).toEqual({ min: 1, max: 5 });
    // The stem is the version's own `questions.ready.question` line, verbatim.
    expect(ready?.text).toBe("استعدادك لبدء تغيير فعلي الآن (1 غير مستعد، 5 مستعد تماماً)");
    expect(ready?.text).toBe(data.questions?.ready?.question);
    // A scale item carries no options, and the builder still marks it required.
    expect(ready?.options).toBeUndefined();
    expect(ready?.required).toBe(true);
  });

  it("validates a numeric answer and refuses a stray string at save time", () => {
    const ready = byKey.get("single.ready")!;
    expect(isAnswerValue(ready, 1)).toBe(true);
    expect(isAnswerValue(ready, 5)).toBe(true);
    expect(isAnswerValue(ready, 0)).toBe(false);
    expect(isAnswerValue(ready, 6)).toBe(false);
    expect(isAnswerValue(ready, 1.5)).toBe(false);
    expect(isAnswerValue(ready, "4")).toBe(false);
  });

  it("keeps a stored string code from a pinned attempt readable and evaluates it identically", () => {
    // Attempts pinned before `ready` became a scale store the code as a string ("4"); the engine
    // must read that exactly as it reads a numeric answer.
    const pinned = toAssessmentAnswers(items, new Map([["single.ready", "4"]]), "m");
    expect(pinned.single.ready).toBe("4");

    const numeric = toAssessmentAnswers(items, new Map([["single.ready", 4]]), "m");
    expect(numeric.single.ready).toBe("4");

    for (const answers of [pinned, numeric]) {
      const profile = evaluate(data, answers).profile;
      expect(profile.ready).toBe(4);
      expect(profile.readyRaw).toBe("4");
    }
  });
});
