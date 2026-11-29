import { MULTI_CHOICE_KEYS, isNumericCode } from "./schema.js";
import type {
  AssessmentAnswers,
  AssessmentVersionData,
  DimensionScore,
  ProfileScope,
  TopDimension,
} from "./types.js";

const HOURS_INDEX: Record<string, number> = { h0: 0, h1: 1, h2: 2, h3: 3, h4: 4 };
const LONGEST_INDEX: Record<string, number> = { l0: 0, l1: 0, l2: 1, l3: 2 };

/**
 * Choice codes like "4" or "1" are numeric; `dur`/`mar`/`sup` codes ("6to24", "s0") are not.
 * This is *the* predicate for that question — validation imports the same one (`schema.isNumericCode`),
 * which is what keeps the declared field type and the produced value in agreement (review finding,
 * both rounds). A version may not mix the two kinds within one key; validation refuses it.
 */
export const isNumericChoice = isNumericCode;

const num = (value: string | undefined): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Aggregation is computed in code, exactly as `engine.aggregation` in the version data
 * describes (it is a description, never parsed). Order of `dims`/`impact` is the seed order,
 * which also defines the `top` tie-break (first dimension with the maximum score).
 */
export function aggregate(data: AssessmentVersionData, answers: AssessmentAnswers): ProfileScope {
  const dims: DimensionScore[] = [];
  const impact: DimensionScore[] = [];
  const by: Record<string, number> = {};
  const imp: Record<string, number> = {};
  let total = 0;
  let impTotal = 0;

  for (const dimension of data.severity.dimensions) {
    let score = 0;
    dimension.items.forEach((_, index) => {
      score += num(String(answers.severity[`${dimension.key}.q${index + 1}`] ?? 0));
    });
    dims.push({ key: dimension.key, title: dimension.title, score });
    by[dimension.key] = score;
    total += score;
  }

  for (const domain of data.impact.domains) {
    let score = 0;
    domain.items.forEach((_, index) => {
      score += num(String(answers.impact[`${domain.key}.q${index + 1}`] ?? 0));
    });
    impact.push({ key: domain.key, title: domain.title, score });
    imp[domain.key] = score;
    impTotal += score;
  }

  // ICD: count of items answered "2" (clearly present).
  let icdN = 0;
  for (const item of data.icdPattern.items) {
    if (answers.icd[item.key] === 2) icdN += 1;
  }

  let mi = 0;
  data.moralIncongruence.items.forEach((_, index) => {
    mi += num(String(answers.moral[`q${index + 1}`] ?? 0));
  });

  const esc = num(answers.single.esc0) + num(answers.single.esc1) + num(answers.single.esc2);

  // Ladder: highest level among the selected persistent signs.
  let ladder = 0;
  const selectedSigns = answers.multi.sx ?? [];
  for (const sign of data.symptomLadder?.signs ?? []) {
    if (selectedSigns.includes(sign.key) && sign.level > ladder) ladder = sign.level;
  }

  const has = (values: string[] | undefined, value: string) => (values ?? []).includes(value);

  const harm = has(selectedSigns, "e3");
  const minors = has(answers.multi.cat, "minors");
  const harmOther = has(answers.multi.flag, "harmother");

  const session =
    num(answers.single.binge) +
    num(answers.single.tabs) +
    num(answers.single.edge) +
    (LONGEST_INDEX[answers.single.longest ?? "l0"] ?? 0);

  // Stable sort keeps seed order on ties (the prototype's `slice().sort` is stable in ES2019+).
  const topSource = dims.reduce<TopDimension | null>((best, current) => {
    if (!best || current.score > best.s)
      return { k: current.key, t: current.title, s: current.score };
    return best;
  }, null);

  const profile: ProfileScope = {
    by,
    imp,
    total,
    impTotal,
    dims,
    impact,
    icdN,
    mi,
    esc,
    ladder,
    harm,
    minors,
    harmOther,
    session,
    hIdx: HOURS_INDEX[answers.single.hrs ?? "h0"] ?? 0,
    top: topSource ?? { k: "", t: "", s: 0 },
    // Derived values are filled in by `applyDerivations` (they are versioned data).
    long: false,
    paid: false,
    impaired: false,
    moralOnly: false,
    icd: false,
    dys: 0,
    path: "none",
    stage: 1,
  };

  // Single answers are exposed on the scope too (`r.mar`, `r.sex`, `r.ready`, …), as in the
  // prototype. Numeric-coded choices (`ready`, `esc0..2`, `binge`, `tabs`, `edge`) become numbers
  // so version logic can compare them; the raw choice stays available as `<key>Raw`.
  for (const [key, value] of Object.entries(answers.single)) {
    profile[key] = isNumericChoice(value) ? Number(value) : value;
    profile[`${key}Raw`] = value;
  }
  // An unticked multi-select is an empty selection, never `undefined`.
  //
  // The profile schema types every multi key `string[]`, and version logic written against it says
  // `has(r.tod, "night")`. A participant may legitimately tick nothing (multi items are optional),
  // so the value has to exist as an empty array — otherwise a rule that reads it throws at
  // evaluation time and the attempt can never produce a result.
  for (const key of MULTI_CHOICE_KEYS) profile[key] = [];
  for (const [key, value] of Object.entries(answers.multi)) {
    profile[key] = value;
  }
  return profile;
}
