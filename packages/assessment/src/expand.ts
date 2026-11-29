import type { AssessmentAnswers, AssessmentVersionData, CompressedDemoCase } from "./types.js";

/**
 * The demo cases in the seed are compressed: `a.<dim>` is the answer for every item of that
 * severity dimension, `b.<domain>` for every item of that impact domain, `c` for every ICD item
 * and `m` for every moral item; `sel` holds single choices and `multi` the multi-select arrays.
 * The engine works on full per-item answers, so the demo cases are expanded first (ARENA-002).
 */
export function expandDemoCase(
  data: AssessmentVersionData,
  demoCase: CompressedDemoCase,
): AssessmentAnswers {
  const severity: Record<string, number> = {};
  for (const dimension of data.severity.dimensions) {
    const value = demoCase.a[dimension.key];
    if (value === undefined)
      throw new Error(`demo case is missing severity dimension "${dimension.key}"`);
    dimension.items.forEach((_, index) => {
      severity[`${dimension.key}.q${index + 1}`] = value;
    });
  }

  const impact: Record<string, number> = {};
  for (const domain of data.impact.domains) {
    const value = demoCase.b[domain.key];
    if (value === undefined) throw new Error(`demo case is missing impact domain "${domain.key}"`);
    domain.items.forEach((_, index) => {
      impact[`${domain.key}.q${index + 1}`] = value;
    });
  }

  const icd: Record<string, number> = {};
  for (const item of data.icdPattern.items) icd[item.key] = demoCase.c;

  const moral: Record<string, number> = {};
  data.moralIncongruence.items.forEach((_, index) => {
    moral[`q${index + 1}`] = demoCase.m;
  });

  const single: Record<string, string> = {};
  for (const [key, value] of Object.entries(demoCase.sel)) {
    // `pk` has no answer for unmarried cases in the seed; keep whatever the case declares.
    single[key] = String(value);
  }

  const multi: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(demoCase.multi)) multi[key] = [...values];

  return { severity, impact, icd, moral, single, multi };
}
