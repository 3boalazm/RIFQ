import type { AssessmentVersionData } from "./types.js";

/** The reviewable sections of a version. Take only the fields used to build comment targets. */
export type ReviewTargetPayload = Partial<
  Pick<
    AssessmentVersionData,
    "severity" | "impact" | "icdPattern" | "moralIncongruence" | "thresholds" | "stages" | "rules"
  >
>;

/** Shared by API and MSW, and by comment key validation. No active-version or approval access. */
export function reviewTargetsFromPayload(payload: ReviewTargetPayload) {
  const item = (section: string, key: string, label: string, text: string) => ({
    itemKey: `item:${key}`,
    itemType: "item" as const,
    group: "items" as const,
    section,
    label,
    text,
  });
  const numbered = (section: string, label: string, items: string[]) =>
    items.map((text, index) => item(section, `${section}.q${index + 1}`, label, text));

  return [
    ...(payload.severity?.dimensions ?? []).flatMap(({ key, title, items }) =>
      numbered(`severity.${key}`, title, items),
    ),
    ...(payload.impact?.domains ?? []).flatMap(({ key, title, items }) =>
      numbered(`impact.${key}`, title, items),
    ),
    ...(payload.icdPattern?.items ?? []).map(({ key, text }) =>
      item("icd", `icd.${key}`, key, text),
    ),
    ...numbered("moral", "moral", payload.moralIncongruence?.items ?? []),
    ...Object.entries(payload.thresholds ?? {}).map(([key, text]) => ({
      itemKey: `threshold:${key}`,
      itemType: "threshold" as const,
      group: "thresholds" as const,
      label: key,
      text,
    })),
    ...Object.entries(payload.stages ?? {}).map(([key, [, label]]) => ({
      itemKey: `stage:${key}`,
      itemType: "stage" as const,
      group: "stages" as const,
      label,
    })),
    ...(payload.rules ?? []).map(({ id, title, advice }) => ({
      itemKey: `rule:${id}`,
      itemType: "rule" as const,
      group: "rules" as const,
      label: title,
      text: advice,
    })),
  ];
}
