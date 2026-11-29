import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { CONSENT_TEXTS } from "@masaha/assessment";
export { CONSENT_TEXTS };

export interface AssessmentPayload {
  meta: { name: string; status?: string };
  consents?: unknown[];
  [key: string]: unknown;
}

/** Reads `data/assessment-v0.json` unchanged (the seed is owned by the clinical owner). */
export function readAssessmentSeed(): AssessmentPayload {
  // Works for the compiled build, tsx (seed/CLI) and tests: walk up from cwd looking for data/.
  const candidates: string[] = [];
  let dir = process.cwd();
  for (let i = 0; i < 5; i += 1) {
    candidates.push(path.join(dir, "data/assessment-v0.json"));
    dir = path.dirname(dir);
  }
  for (const candidate of candidates) {
    try {
      return JSON.parse(readFileSync(candidate, "utf8")) as AssessmentPayload;
    } catch {
      continue;
    }
  }
  throw new Error("data/assessment-v0.json not found (run from the repository root)");
}

/** Canonical JSON hash: keys sorted so the same content always hashes the same. */
export function contentHash(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (input && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, canonical(v)]),
      );
    }
    return input;
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

export const ASSESSMENT_VERSION_ID = "assessment-v0";
export const CURRENT_SEED_VERSION_ID = "assessment-v1";

function readSeedFile(filename: string): AssessmentPayload {
  let dir = process.cwd();
  for (let i = 0; i < 5; i += 1) {
    try {
      return JSON.parse(
        readFileSync(path.join(dir, "data", filename), "utf8"),
      ) as AssessmentPayload;
    } catch {
      dir = path.dirname(dir);
    }
  }
  throw new Error(`${filename} not found (run from the repository root)`);
}

/** Version payloads are immutable; v1 is v0 plus the separately maintained additions file. */
export function versionPayloadFor(id: string): AssessmentPayload {
  const base = readAssessmentSeed();
  if (id === ASSESSMENT_VERSION_ID)
    return { ...base, consents: CONSENT_TEXTS.map((c) => ({ ...c })) };
  if (id === CURRENT_SEED_VERSION_ID) {
    const additions = readSeedFile("assessment-v1.additions.json");
    return { ...base, ...additions, consents: CONSENT_TEXTS.map((c) => ({ ...c })) };
  }
  throw new Error(`unknown seed version ${id}`);
}

/** Ordered immutable seed list; v0's source bytes remain unchanged. */
export const SEED_VERSION_IDS = [ASSESSMENT_VERSION_ID, CURRENT_SEED_VERSION_ID] as const;

/** Backwards-compatible v0 payload for callers that explicitly need the original seed. */
export function versionPayload(): AssessmentPayload {
  return versionPayloadFor(ASSESSMENT_VERSION_ID);
}
