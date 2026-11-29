import { approvalItems } from "@masaha/assessment";
import { contentHash } from "./seed-payload";

export function itemHashes(payload: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    [...approvalItems(payload)].map(([key, value]) => [key, contentHash(value)]),
  );
}
