import type { AnswerValue, AnsweredItem, AttemptItem, AttemptItems } from "@masaha/contracts";

/**
 * The questionnaire's shape, taken entirely from `listAttemptItems` (same logic as the web).
 * Nothing here types clinical text: stems, option labels and scale bounds all come from the API.
 */
export interface QuestionnaireStep {
  section: string;
  items: AttemptItem[];
}

/**
 * The steps are the pinned version's own sections, in the order the API returns them. No splitting
 * or merging: the grouping is data, so a version that adds a section gets a step for free.
 */
export function stepsOf(items: AttemptItem[]): QuestionnaireStep[] {
  const steps: QuestionnaireStep[] = [];
  for (const item of items) {
    const last = steps[steps.length - 1];
    if (last && last.section === item.section) last.items.push(item);
    else steps.push({ section: item.section, items: [item] });
  }
  return steps;
}

export type AnswerMap = Record<string, AnswerValue>;

export function answersFrom(saved: AnsweredItem[]): AnswerMap {
  const map: AnswerMap = {};
  for (const answer of saved) map[answer.itemKey] = answer.value;
  return map;
}

/** The answers of the given items, as the save request takes them. */
export function answersOf(items: AttemptItem[], answers: AnswerMap): AnsweredItem[] {
  const rows: AnsweredItem[] = [];
  for (const item of items) {
    const value = answers[item.itemKey];
    if (value !== undefined) rows.push({ itemKey: item.itemKey, value });
  }
  return rows;
}

/** A question with no text is a version defect: say so, never render a blank control. */
export function hasText(item: AttemptItem): boolean {
  return typeof item.text === "string" && item.text.trim().length > 0;
}

/** Resume: the step of the first required item with no saved answer (or the last step). */
export function resumeStep(bundle: AttemptItems): number {
  const grouped = stepsOf(bundle.items);
  const saved = new Set(bundle.answers.map((answer) => answer.itemKey));
  const index = grouped.findIndex((step) =>
    step.items.some((item) => item.required && !saved.has(item.itemKey)),
  );
  return index === -1 ? Math.max(grouped.length - 1, 0) : index;
}

/** The index of the first step that holds one of the given item keys, or -1. */
export function stepOfKeys(steps: QuestionnaireStep[], keys: ReadonlySet<string>): number {
  return steps.findIndex((step) => step.items.some((item) => keys.has(item.itemKey)));
}
