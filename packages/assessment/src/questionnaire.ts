import { choiceSets, isNumericCode } from "./schema.js";
import type {
  AssessmentAnswers,
  AssessmentVersionData,
  QuestionnaireItem,
  QuestionnaireItemData,
  Wording,
} from "./types.js";

/**
 * The participant questionnaire (ARENA-005).
 *
 * A participant never renders clinical copy of its own: the server sends the item list of the
 * attempt's **pinned** version, with every `{m, f}` wording resolved by the attempt's `sex`
 * (`contracts/openapi/masaha-v0.yaml`, AttemptItemBase.text). This module is the single place that
 * turns version data into that list, so the API, the web preview and mobile cannot drift apart.
 *
 * Two sources, in this order:
 *
 *  1. `questionnaire` declared in the version payload. Full control over order, sections, kinds,
 *     wording and requiredness. This is the shape a clinical owner publishes when the wording is
 *     approved; it is also the only way to describe a question whose stem is not one of the
 *     severity/impact/ICD/moral items.
 *  2. Otherwise the sections the version already declares: severity dimensions, impact domains, ICD
 *     pattern items, moral-incongruence items, plus the engine's choice keys. Option **codes** come
 *     from the version's own code sets (`choiceSets`); option labels come from the version's own
 *     maps — `spending`, `weeklyHours`, `sessionPattern.longest`, `channels`, `timeOfDay`,
 *     `contentCategories`, `triggers`, `flags`, `symptomLadder.signs`, `escalation.options` and the
 *     `questions` block — which is the one shape for every choice stem and its option labels.
 *
 * The builder never invents wording: a question or option the pinned version leaves blank keeps an
 * empty string, which the contract allows and which the validator refuses at publication
 * (`validateDocument`).
 *
 * The gate values are not items: `sex` and the age band are collected by `startSelfAssessment`.
 * `sex` is injected into the engine answers (rule R21 reads it); the age code is not, because the
 * version declares no code space for bands and no rule reads it.
 */

/** Which section of the flow an item belongs to (contract `AttemptItemBase.section`). */
export type ItemSection = "severity" | "impact" | "icd" | "moral" | "single" | "multi";

/** Thrown when a version cannot produce a questionnaire at all (bad scale prose, bad declaration). */
export class QuestionnaireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuestionnaireError";
  }
}

/** `{m, f}` wording is resolved by the attempt's `sex`; anything else falls back to the string. */
export function resolveWording(value: Wording | undefined, sex: string | undefined): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (sex === "f") return value.f ?? value.m ?? "";
  return value.m ?? value.f ?? "";
}

/**
 * `min`/`max` for a scale-coded section, read from the version's own prose:
 *
 *   "1-7 (never..always), past 6 months"  → 1..7
 *   "0-4"                                  → 0..4
 *   "0 no / 1 sometimes / 2 clearly"       → 0..2
 *
 * A version whose prose states neither form is refused instead of defaulting to a range no
 * consultant wrote. Scale bounds are clinical content; they are never hard-coded here.
 */
export function scaleBoundsFromProse(prose: unknown, label: string): { min: number; max: number } {
  if (typeof prose === "string") {
    const range = /(\d+)\s*[-–]\s*(\d+)/.exec(prose);
    if (range) {
      const min = Number(range[1]);
      const max = Number(range[2]);
      if (Number.isFinite(min) && Number.isFinite(max) && min <= max) return { min, max };
    }
    const codes = [...prose.matchAll(/(?:^|[\s/])(\d+)\s+[^\s/]/g)].map((m) => Number(m[1]));
    if (codes.length >= 2) {
      return { min: Math.min(...codes), max: Math.max(...codes) };
    }
  }
  throw new QuestionnaireError(`${label}: cannot read the scale bounds from the version data`);
}

/** Stable, contract-shaped key: `<section>.<key>`. */
const itemKeyOf = (section: ItemSection, key: string): string => `${section}.${key}`;

function scaleItem(
  section: ItemSection,
  key: string,
  text: string,
  bounds: { min: number; max: number },
  required = true,
  anchors?: { minLabel?: string; maxLabel?: string },
): QuestionnaireItem {
  return {
    itemKey: itemKeyOf(section, key),
    section,
    kind: "scale",
    text,
    required,
    scale: {
      min: bounds.min,
      max: bounds.max,
      ...(anchors?.minLabel ? { minLabel: anchors.minLabel } : {}),
      ...(anchors?.maxLabel ? { maxLabel: anchors.maxLabel } : {}),
    },
  };
}

/**
 * The choice keys of the engine's answer space that the questionnaire exposes, in a fixed order.
 * Codes come from the engine registry (`choiceSets`, i.e. the version's own maps plus the engine's
 * declared code sets); labels come from the version where it declares them.
 *
 * `ready` is not a choice: the seed declares it as a 1..5 scale (`questions.ready`, and the
 * prototype — `artifacts/prototype-v3/index.html`), and the engine reads it as a number. It is
 * served as a `scale` item like the other scale sections, not as five single choices, so the
 * participant picks a point on a line rather than a labelled button.
 */
const SINGLE_CHOICE_QUESTIONS: readonly {
  key: string;
  /** Version map holding `<code> → label`, when the version has one. */
  labels?: "spending" | "weeklyHours" | "longest" | "escalation";
  /** Version list whose entries are this item's own texts, one per question. */
  texts?: "escalation";
  textIndex?: number;
}[] = [
  { key: "mar" },
  { key: "pk" },
  { key: "spend", labels: "spending" },
  { key: "longest", labels: "longest" },
  { key: "binge" },
  { key: "tabs" },
  { key: "edge" },
  { key: "esc0", labels: "escalation", texts: "escalation", textIndex: 0 },
  { key: "esc1", labels: "escalation", texts: "escalation", textIndex: 1 },
  { key: "esc2", labels: "escalation", texts: "escalation", textIndex: 2 },
  { key: "dur" },
  { key: "hrs", labels: "weeklyHours" },
  { key: "att" },
  { key: "ready" },
  { key: "sup" },
  { key: "goal" },
];

const MULTI_CHOICE_QUESTIONS: readonly {
  key: string;
  labels?: "channels" | "timeOfDay" | "contentCategories" | "triggers" | "flags" | "symptomLadder";
}[] = [
  { key: "ch", labels: "channels" },
  // Engine order (MULTI_CHOICE_KEYS): ch, tod, cat, sx, trg, flag.
  { key: "tod", labels: "timeOfDay" },
  { key: "cat", labels: "contentCategories" },
  { key: "sx", labels: "symptomLadder" },
  { key: "trg", labels: "triggers" },
  { key: "flag", labels: "flags" },
];

/** Option labels a version declares for one choice key, as `code → wording`. */
function declaredOptions(
  data: AssessmentVersionData,
  key: string,
  labels: string | undefined,
): { value: string; label: Wording }[] | undefined {
  if (labels === "spending" && key === "spend") return entriesOf(data.spending);
  if (labels === "weeklyHours" && key === "hrs") return entriesOf(data.weeklyHours);
  if (labels === "longest" && key === "longest") return entriesOf(data.sessionPattern?.longest);
  if (labels === "channels" && key === "ch") return entriesOf(titles(data.channels));
  if (labels === "timeOfDay" && key === "tod") return entriesOf(titles(data.timeOfDay?.options));
  if (labels === "contentCategories" && key === "cat")
    return entriesOf(titles(data.contentCategories));
  if (labels === "triggers" && key === "trg") return entriesOf(titles(data.triggers));
  if (labels === "flags" && key === "flag") return entriesOf(titles(data.flags));
  if (labels === "symptomLadder" && key === "sx") {
    return (data.symptomLadder?.signs ?? []).map((sign) => ({ value: sign.key, label: sign.text }));
  }
  if (labels === "escalation") {
    // A payload pinned before D34 declares no escalation options: fall back to the engine's code
    // set exactly as main did (`undefined`, not `[]`, or the three items would vanish and their
    // stored answers be dropped — review of PR #21 @ ed59754; see legacy-parity.test.ts).
    if (!data.escalation?.options) return undefined;
    return data.escalation.options.map((option) => ({
      value: option.key,
      label: option.title,
    }));
  }
  // The `questions` block: the whole question + options, the `timeOfDay` shape.
  const declared = data.questions?.[key];
  if (declared?.options) {
    return declared.options.map((option) => ({ value: option.key, label: option.title }));
  }
  return undefined;
}

/**
 * The stem of a choice question the version writes down: `timeOfDay.question` (D33), the
 * escalation stems for esc0..esc2, or the `questions` block — the one shape for every choice stem.
 */
function declaredQuestion(data: AssessmentVersionData, key: string): Wording | undefined {
  if (key === "tod") return data.timeOfDay?.question;
  return data.questions?.[key]?.question;
}

const entriesOf = (record: Record<string, string> | undefined) =>
  Object.entries(record ?? {}).map(([value, label]) => ({ value, label }));

const titles = (list: { key: string; title: string }[] | undefined) =>
  Object.fromEntries((list ?? []).map((entry) => [entry.key, entry.title]));

/**
 * The bounds of a declared scale item.
 *
 * `min` and `max` are required by the contract (`AttemptItem.scale` in
 * `contracts/openapi/masaha-v0.yaml`), so a declaration that carries no scale, an empty one, a
 * non-integer, a non-finite value or an inverted pair is refused rather than published into a
 * response the client cannot render (review finding: `scale: {}` passed publication and produced an
 * item without the required bounds).
 */
function declaredScaleBounds(
  itemKey: string,
  scale: QuestionnaireItemData["scale"],
): { min: number; max: number } {
  if (!scale) throw new QuestionnaireError(`questionnaire: ${itemKey} has no scale`);
  const { min, max } = scale;
  const whole = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value);
  if (!whole(min) || !whole(max)) {
    throw new QuestionnaireError(
      `questionnaire: ${itemKey} needs an integer scale min and max (got ${String(min)} and ${String(max)})`,
    );
  }
  if (min > max) {
    throw new QuestionnaireError(`questionnaire: ${itemKey} has scale min ${min} above max ${max}`);
  }
  return { min, max };
}

/** The declared questionnaire wins; if it exists it must be complete, never silently topped up. */
function fromDeclaration(
  data: AssessmentVersionData,
  sex: string | undefined,
): QuestionnaireItem[] {
  const declared = data.questionnaire;
  if (!declared?.items?.length) {
    throw new QuestionnaireError("questionnaire: `items` must list at least one question");
  }
  const seen = new Set<string>();
  return declared.items.map((item: QuestionnaireItemData) => {
    if (typeof item.itemKey !== "string" || item.itemKey.length === 0) {
      throw new QuestionnaireError("questionnaire: every item needs an itemKey");
    }
    if (seen.has(item.itemKey)) {
      throw new QuestionnaireError(`questionnaire: duplicate itemKey ${item.itemKey}`);
    }
    seen.add(item.itemKey);
    const section = (item.section ?? item.itemKey.split(".")[0]) as ItemSection;
    const base = {
      itemKey: item.itemKey,
      section: String(section),
      text: resolveWording(item.text, sex),
      required: item.required ?? item.kind !== "multi",
    };
    if (item.kind === "scale") {
      const scale = item.scale;
      // Throws when the declaration carries no usable bounds; the labels below are read from the
      // same object, so a version cannot publish a `min`/`max` pair with half its wording.
      const bounds = declaredScaleBounds(item.itemKey, scale);
      return {
        ...base,
        kind: "scale" as const,
        scale: {
          min: bounds.min,
          max: bounds.max,
          ...(scale?.minLabel !== undefined
            ? { minLabel: resolveWording(scale.minLabel, sex) }
            : {}),
          ...(scale?.maxLabel !== undefined
            ? { maxLabel: resolveWording(scale.maxLabel, sex) }
            : {}),
        },
      };
    }
    if (item.kind !== "single" && item.kind !== "multi") {
      throw new QuestionnaireError(`questionnaire: ${item.itemKey} has an unknown kind`);
    }
    if (!item.options?.length) {
      throw new QuestionnaireError(`questionnaire: ${item.itemKey} has no options`);
    }
    return {
      ...base,
      kind: item.kind,
      options: item.options.map((option) => ({
        value: String(option.value),
        label: resolveWording(option.label, sex),
      })),
    };
  });
}

/**
 * The item list of one attempt, resolved for its `sex`. Deterministic: same version plus same sex
 * always gives the same list, so a saved answer keeps meaning what it meant when it was given.
 */
export function buildQuestionnaire(
  data: AssessmentVersionData,
  sex: string | undefined,
): QuestionnaireItem[] {
  if (data.questionnaire) return fromDeclaration(data, sex);

  const items: QuestionnaireItem[] = [];

  const severityBounds = scaleBoundsFromProse(data.severity?.scale, "severity.scale");
  for (const dimension of data.severity?.dimensions ?? []) {
    dimension.items.forEach((text, index) => {
      items.push(
        scaleItem(
          "severity",
          `${dimension.key}.q${index + 1}`,
          resolveWording(text, sex),
          severityBounds,
          true,
          {
            ...(data.severity?.minLabel !== undefined
              ? { minLabel: resolveWording(data.severity?.minLabel, sex) }
              : {}),
            ...(data.severity?.maxLabel !== undefined
              ? { maxLabel: resolveWording(data.severity?.maxLabel, sex) }
              : {}),
          },
        ),
      );
    });
  }

  const impactBounds = scaleBoundsFromProse(data.impact?.scale, "impact.scale");
  for (const domain of data.impact?.domains ?? []) {
    domain.items.forEach((text, index) => {
      items.push(
        scaleItem("impact", `${domain.key}.q${index + 1}`, resolveWording(text, sex), impactBounds),
      );
    });
  }

  const icdBounds = scaleBoundsFromProse(data.icdPattern?.scale, "icdPattern.scale");
  for (const item of data.icdPattern?.items ?? []) {
    items.push(
      scaleItem("icd", item.key, resolveWording(item.text, sex), icdBounds, true, {
        ...(data.icdPattern?.minLabel !== undefined
          ? { minLabel: resolveWording(data.icdPattern?.minLabel, sex) }
          : {}),
        ...(data.icdPattern?.maxLabel !== undefined
          ? { maxLabel: resolveWording(data.icdPattern?.maxLabel, sex) }
          : {}),
      }),
    );
  }

  const moralBounds = scaleBoundsFromProse(
    data.moralIncongruence?.scale,
    "moralIncongruence.scale",
  );
  (data.moralIncongruence?.items ?? []).forEach((text, index) => {
    items.push(scaleItem("moral", `q${index + 1}`, resolveWording(text, sex), moralBounds));
  });

  const codes = choiceSets(data);
  const escalation = data.escalation?.items ?? [];

  for (const question of SINGLE_CHOICE_QUESTIONS) {
    const text =
      question.texts === "escalation" && question.textIndex !== undefined
        ? resolveWording(escalation[question.textIndex], sex)
        : resolveWording(declaredQuestion(data, question.key), sex);
    if (question.key === "ready" && (data.questions?.ready?.options ?? []).length > 0) {
      // `ready` is served as a scale: the bounds are the version's own declared codes (the seed
      // writes 1..5), never invented here. A version that declares a code space with non-numeric
      // codes is refused rather than silently bounded.
      const codes = (data.questions?.ready?.options ?? []).map((option) => String(option.key));
      const numerics = codes.map((code) => Number(code));
      if (numerics.some((n) => !Number.isFinite(n))) {
        throw new QuestionnaireError("questionnaire: single.ready needs numeric codes");
      }
      items.push(
        scaleItem(
          "single",
          question.key,
          text,
          {
            min: Math.min(...numerics),
            max: Math.max(...numerics),
          },
          true,
        ),
      );
      continue;
    }
    // A pinned payload from before the questions block existed (main) serves ready as a
    // single choice, exactly as the main builder did — the legacy branch is not removable.
    const declared = declaredOptions(data, question.key, question.labels);
    const values = declared?.map((option) => option.value) ?? codes.get(question.key) ?? [];
    if (values.length === 0) continue; // the version declares no code space for it
    items.push({
      itemKey: itemKeyOf("single", question.key),
      section: "single",
      kind: "single",
      text,
      required: true,
      options: values.map((value) => ({
        value,
        label: resolveWording(declared?.find((option) => option.value === value)?.label, sex),
      })),
    });
  }

  for (const question of MULTI_CHOICE_QUESTIONS) {
    const declared = declaredOptions(data, question.key, question.labels);
    if (!declared?.length) continue; // a multi-select with no declared options cannot be shown
    items.push({
      itemKey: itemKeyOf("multi", question.key),
      section: "multi",
      kind: "multi",
      text: resolveWording(declaredQuestion(data, question.key), sex),
      // Multi-selects are optional everywhere in this flow (the participant may tick nothing).
      required: false,
      options: declared.map((option) => ({
        value: option.value,
        label: resolveWording(option.label, sex),
      })),
    });
  }

  return items;
}

/** One answer value as the contract types it (`AnswerValue`). */
export type AnswerValue = number | string | string[];

/**
 * Whole-batch answer validation. Returns the rejected item keys, in request order, deduplicated.
 * The caller refuses the entire batch when the list is not empty — a partially saved batch would
 * leave a participant unable to tell which answers the server kept.
 */
export function rejectedAnswerKeys(
  items: readonly QuestionnaireItem[],
  answers: readonly { itemKey: string; value: unknown }[],
): string[] {
  const byKey = new Map(items.map((item) => [item.itemKey, item]));
  const rejected: string[] = [];
  for (const answer of answers) {
    const item = byKey.get(answer.itemKey);
    if (!item || !isAnswerValue(item, answer.value)) {
      if (!rejected.includes(answer.itemKey)) rejected.push(answer.itemKey);
    }
  }
  return rejected;
}

/** `scale` → an integer inside the declared range; `single` → one declared code; `multi` → codes. */
export function isAnswerValue(item: QuestionnaireItem, value: unknown): boolean {
  if (item.kind === "scale") {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    if (!Number.isInteger(value)) return false;
    const bounds = item.scale ?? { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY };
    return value >= bounds.min && value <= bounds.max;
  }
  const values = new Set((item.options ?? []).map((option) => option.value));
  if (item.kind === "single") return typeof value === "string" && values.has(value);
  if (!Array.isArray(value)) return false;
  if (!value.every((entry) => typeof entry === "string" && values.has(entry))) return false;
  return new Set(value).size === value.length;
}

/** Required keys with no stored answer, in presentation order (contract ATTEMPT_INCOMPLETE). */
export function missingItemKeys(
  items: readonly QuestionnaireItem[],
  answered: Iterable<string>,
): string[] {
  const answeredKeys = new Set(answered);
  return items
    .filter((item) => item.required && !answeredKeys.has(item.itemKey))
    .map((i) => i.itemKey);
}

/** Empty engine answer set; `single.sex` is filled from the gate when it is known. */
export function emptyAnswers(sex?: string | null): AssessmentAnswers {
  return {
    severity: {},
    impact: {},
    icd: {},
    moral: {},
    single: sex ? { sex } : {},
    multi: {},
  };
}

/**
 * Maps stored per-item answers into the engine's answer model (`AssessmentAnswers`).
 *
 * The section prefix of the item key selects the bucket — `severity.mood.q2` → `severity["mood.q2"]`
 * — so the same persisted rows feed `evaluate()` exactly as the demo cases do.
 */
export function toAssessmentAnswers(
  items: readonly QuestionnaireItem[],
  responses: ReadonlyMap<string, AnswerValue> | Record<string, AnswerValue>,
  sex?: string | null,
): AssessmentAnswers {
  const isMap = responses instanceof Map;
  const read = (key: string): AnswerValue | undefined =>
    isMap
      ? (responses as ReadonlyMap<string, AnswerValue>).get(key)
      : (responses as Record<string, AnswerValue>)[key];
  const answers = emptyAnswers(sex);
  const byKey = new Map(items.map((item) => [item.itemKey, item]));
  for (const item of items) {
    const value = read(item.itemKey);
    if (value === undefined) continue;
    const [section, ...rest] = item.itemKey.split(".");
    const key = rest.join(".");
    switch (section) {
      case "severity":
        if (typeof value === "number") answers.severity[key] = value;
        break;
      case "impact":
        if (typeof value === "number") answers.impact[key] = value;
        break;
      case "icd":
        if (typeof value === "number") answers.icd[key] = value;
        break;
      case "moral":
        if (typeof value === "number") answers.moral[key] = value;
        break;
      case "single": {
        // A scale item served in the `single` section (`single.ready`) is numeric. Stored rows
        // pinned before it became a scale hold the code as a string ("3"): they must still
        // evaluate, so a numeric string is accepted and stored as-is — the engine coerces it to
        // a number exactly as it always has.
        const servedItem = byKey.get(item.itemKey);
        if (servedItem?.kind === "scale") {
          if (typeof value === "number" && Number.isFinite(value)) {
            answers.single[key] = String(value);
          } else if (typeof value === "string" && isNumericCode(value)) {
            answers.single[key] = value;
          }
          break;
        }
        if (typeof value === "string") answers.single[key] = value;
        break;
      }
      case "multi":
        if (Array.isArray(value)) answers.multi[key] = [...value];
        break;
      default:
        break;
    }
  }
  return answers;
}
