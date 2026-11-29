import { reviewTargetsFromPayload, type ReviewTargetPayload } from "@masaha/assessment";
import type { ItemType } from "./dto";

/**
 * Validates an item key against the attempt's pinned version.
 * Keys must exist in that exact version payload — never in "the current version" (AT-01).
 */
export type VersionPayloadShape = ReviewTargetPayload & {
  planPhases?: string[];
  basePlan?: Record<string, string[]>;
  consents?: { consentKey: string }[];
};

export function knownItemKeys(payload: VersionPayloadShape): Set<string> {
  const keys = new Set(reviewTargetsFromPayload(payload).map(({ itemKey }) => itemKey));
  for (const rule of payload.rules ?? []) keys.add(`advice:${rule.id}`);
  (payload.planPhases ?? []).forEach((_, i) => keys.add(`phase:${i}`));
  for (const [phase, items] of Object.entries(payload.basePlan ?? {})) {
    items.forEach((_, i) => keys.add(`plan:basePlan.${phase}.${i + 1}`));
  }
  (payload.consents ?? []).forEach((c) => keys.add(`text:consent.${c.consentKey}`));
  return keys;
}

export function itemTypeMatchesKey(itemType: ItemType, itemKey: string): boolean {
  const prefix = itemKey.split(":")[0];
  switch (itemType) {
    case "rule":
      return prefix === "rule";
    case "advice":
      return prefix === "advice";
    case "stage":
      return prefix === "stage";
    case "threshold":
      return prefix === "threshold";
    case "item":
      return prefix === "item";
    case "text":
      return prefix === "text" || prefix === "phase" || prefix === "plan";
  }
}
