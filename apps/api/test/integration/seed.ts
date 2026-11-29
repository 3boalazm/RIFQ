import { sql } from "./harness";
import { expandDemoCase } from "@masaha/assessment";
import type { AssessmentVersionData } from "@masaha/assessment";
import {
  ASSESSMENT_VERSION_ID,
  contentHash,
  versionPayload,
} from "../../src/versions/seed-payload";

/** Seeds assessment-v0 exactly as the production seed does (payload + consent texts). */
export async function seedVersion(): Promise<void> {
  await seedVersionWith(versionPayload());
}

/**
 * Seeds a *modified* payload under the same id. A published version is immutable (trigger, ARENA-001
 * finding 5), so a test that needs different content re-seeds rather than editing in place: delete
 * and insert, which is what "publish a new version id" means here since the id is what the seed owns.
 */
export async function seedVersionWith(payload: Record<string, unknown>): Promise<void> {
  await sql(`DELETE FROM clinical.assessment_version WHERE id = $1`, [ASSESSMENT_VERSION_ID]);
  await sql(
    `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
     VALUES ($1, 'published', $2, $3::jsonb, now())`,
    [ASSESSMENT_VERSION_ID, contentHash(payload), JSON.stringify(payload)],
  );
}

/**
 * Publishes a **new** version id and retires the one that was published (one active version per
 * environment, data-model §4). Used to prove that an attempt keeps the version pinned at its start.
 */
export async function publishNewVersion(
  versionId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await sql(
    `UPDATE clinical.assessment_version
        SET status = 'retired', retired_at = now()
      WHERE status = 'published'`,
  );
  await sql(
    `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
     VALUES ($1, 'published', $2, $3::jsonb, now())`,
    [versionId, contentHash(payload), JSON.stringify(payload)],
  );
}

/** The seeded payload as a mutable copy, for pin-isolation and wording tests. */
export function withPayload(
  change: (payload: Record<string, unknown>) => void,
): Record<string, unknown> {
  const payload = structuredClone(versionPayload()) as unknown as Record<string, unknown>;
  change(payload);
  return payload;
}

// ---------------------------------------------------------------- demo answers

const version = versionPayload() as unknown as AssessmentVersionData;

/**
 * The demo case as a save batch, keyed exactly as the item list is. Shared by the suites that
 * answer whole demo cases through the API (participant, registration/claim).
 */
export function demoBatch(caseIndex: number): { itemKey: string; value: unknown }[] {
  const demoCase = version.demoCases?.[caseIndex];
  if (!demoCase) throw new Error(`no demo case ${caseIndex}`);
  const answers = expandDemoCase(version, demoCase);
  const rows: { itemKey: string; value: unknown }[] = [];
  for (const [key, value] of Object.entries(answers.severity))
    rows.push({ itemKey: `severity.${key}`, value });
  for (const [key, value] of Object.entries(answers.impact))
    rows.push({ itemKey: `impact.${key}`, value });
  for (const [key, value] of Object.entries(answers.icd))
    rows.push({ itemKey: `icd.${key}`, value });
  for (const [key, value] of Object.entries(answers.moral))
    rows.push({ itemKey: `moral.${key}`, value });
  for (const [key, value] of Object.entries(answers.single)) {
    if (key === "sex" || key === "age") continue;
    if (key === "ready") {
      rows.push({ itemKey: `single.${key}`, value: Number(value) });
      continue;
    }
    rows.push({ itemKey: `single.${key}`, value });
  }
  for (const [key, value] of Object.entries(answers.multi)) {
    rows.push({ itemKey: `multi.${key}`, value });
  }
  return rows;
}

/** The case's sex, from the demo case's sel. */
export function demoCaseSex(caseIndex: number): string {
  return version.demoCases?.[caseIndex]?.sel.sex ?? "m";
}
