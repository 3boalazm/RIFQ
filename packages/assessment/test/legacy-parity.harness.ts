/**
 * Legacy parity harness (review of PR #21 @ ed59754).
 *
 * One function, run against two implementations:
 *  - main@74c1008, once, to capture `tests/fixtures/legacy-parity-74c1008.json`
 *    (`scripts/capture-legacy-parity.ts`, run against a checkout of that commit);
 *  - the current package, in `legacy-parity.test.ts`, which must reproduce the capture exactly.
 *
 * It takes the library as an argument so the very same code computes both sides, and it is typed
 * structurally (not against this package's types) because one side is an older version of it.
 * Nothing here is a hand-written expectation: the expected side is whatever main computed.
 */
type Json = Record<string, unknown>;
type Item = { itemKey: string; section: string; kind: string; required: boolean; scale?: unknown; options?: { value: string }[] };
type Answers = Record<"severity" | "impact" | "icd" | "moral" | "single" | "multi", Json>;

export type ParityLib = {
  buildQuestionnaire: (data: never, sex: string | undefined) => Item[];
  toAssessmentAnswers: (items: never, responses: Map<string, unknown>, sex: string) => unknown;
  expandDemoCase: (data: never, demoCase: never) => unknown;
  evaluate: (
    data: never,
    answers: never,
  ) => { profile: Json; rawMatchedRules: { ruleId: string }[] };
};

/** Stored per-item responses rebuilt from engine answers, as a participant client would save them. */
function responsesFor(items: Item[], answers: Answers): Map<string, unknown> {
  const responses = new Map<string, unknown>();
  for (const item of items) {
    const [section, ...rest] = item.itemKey.split(".");
    const bucket = (answers as Record<string, Json | undefined>)[section ?? ""];
    const value = bucket?.[rest.join(".")];
    if (value !== undefined) responses.set(item.itemKey, value);
  }
  return responses;
}

/** The cases compared: the four demo cases, plus case 0 with escalation answers that fire R05. */
function casesOf(lib: ParityLib, seed: Json): { name: string; sex: string; answers: Answers }[] {
  const demoCases = (seed.demoCases as unknown[] | undefined) ?? [];
  const demo = demoCases.map((demoCase, index) => {
    const answers = lib.expandDemoCase(seed as never, demoCase as never) as Answers;
    return { name: `demo${index}`, sex: String(answers.single.sex ?? "m"), answers };
  });
  const first = demo[0];
  if (!first) throw new Error("legacy parity: the seed has no demo case 0");
  const r05 = structuredClone(first.answers);
  r05.single.esc0 = "2";
  r05.single.esc1 = "2";
  r05.single.esc2 = "0";
  return [...demo, { name: "demo0-escalation-R05", sex: first.sex, answers: r05 }];
}

export function computeLegacyParity(lib: ParityLib, seed: Json) {
  const questionnaire = Object.fromEntries(
    ["m", "f"].map((sex) => [
      sex,
      lib.buildQuestionnaire(seed as never, sex).map((item) => ({
        item: item.itemKey,
        section: item.section,
        kind: item.kind,
        required: item.required,
        scale: item.scale ?? null,
        options: (item.options ?? []).map((option) => option.value),
      })),
    ]),
  );
  const cases = casesOf(lib, seed).map(({ name, sex, answers }) => {
    const items = lib.buildQuestionnaire(seed as never, sex);
    const scorerInput = lib.toAssessmentAnswers(items as never, responsesFor(items, answers), sex);
    const result = lib.evaluate(seed as never, scorerInput as never);
    return {
      name,
      scorerInput,
      profile: {
        total: result.profile.total,
        stage: result.profile.stage,
        ladder: result.profile.ladder,
        path: result.profile.path,
        esc: result.profile.esc,
      },
      rules: result.rawMatchedRules.map((rule) => rule.ruleId),
    };
  });
  return { questionnaire, cases };
}
