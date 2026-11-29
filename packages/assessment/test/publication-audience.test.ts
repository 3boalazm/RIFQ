import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONSENT_TEXTS, validateDocument } from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

/**
 * Publication validation (GPT review of PR #21). The regressions below are the exact shapes the
 * review refused to ship: a document whose `audience` block is absent, or whose gate choices
 * (`sex` / `ageBands`) are empty — a version that cannot start a valid attempt must not publish.
 *
 * "The previous version stays active" is structural, not something this unit test can observe:
 * `publish()` maps a failed validation to a 409 `PUBLISH_BLOCKED` before it touches the
 * published-row update, so a refused payload leaves the old version active. The unit-level
 * regression is that `validateDocument` refuses — nothing below this line can publish.
 */
const repoRoot = path.resolve(__dirname, "../../..");
const seed = JSON.parse(
  readFileSync(path.join(repoRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;

/** The seed verbatim plus the consent texts the API pins into the stored payload. */
function seededDraft(): AssessmentVersionData {
  const draft = structuredClone(seed) as AssessmentVersionData;
  draft.consents = structuredClone([...CONSENT_TEXTS]) as AssessmentVersionData["consents"];
  return draft;
}

describe("publication validation — the audience gate", () => {
  it("refuses a document with no audience block at all", () => {
    const draft = seededDraft();
    const without = draft as Record<string, unknown>;
    delete without.audience;

    const result = validateDocument(without as never);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("audience block is missing"),
      }),
    );
  });

  it("refuses a document whose gate sex choices are empty", () => {
    const draft = seededDraft();
    draft.audience = { ...draft.audience, sex: [] };

    const result = validateDocument(draft);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("sex"),
      }),
    );
  });

  it("refuses a document whose gate age bands are empty", () => {
    const draft = seededDraft();
    draft.audience = { ...draft.audience, ageBands: [] };

    const result = validateDocument(draft);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("ageBands"),
      }),
    );
  });

  it("refuses blank gate choices (an empty string among the options)", () => {
    const draft = seededDraft();
    draft.audience = { ...draft.audience, sex: ["m", ""] };

    const result = validateDocument(draft);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "INVALID_QUESTIONNAIRE",
        message: expect.stringContaining("blank choice"),
      }),
    );
  });
});
