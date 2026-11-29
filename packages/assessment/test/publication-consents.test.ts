import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONSENT_TEXTS, validateDocument } from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

/**
 * Publication validation (GPT review of PR #21). The regression below is the exact shape the
 * review refused to ship: a payload that drops the participant privacy notice — every
 * participant is then refused always (the participant path requires the consent before any
 * participant operation), so the document must not publish.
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

describe("publication validation — consent sets", () => {
  it("the seeded payload is valid, so the refusal below is a regression, not a pre-existing finding", () => {
    expect(validateDocument(seededDraft()).ok).toBe(true);
  });

  it("refuses a payload that drops the participant privacy notice", () => {
    const draft = seededDraft();
    draft.consents = (draft.consents as Record<string, unknown>[]).filter(
      (c) => c.consentKey !== "participant_privacy_notice",
    ) as AssessmentVersionData["consents"];

    const result = validateDocument(draft);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "MISSING_CONSENT",
        message: expect.stringContaining("participant_privacy_notice"),
      }),
    );
  });

  it("refuses a payload whose consents array is empty", () => {
    const draft = seededDraft();
    draft.consents = [] as AssessmentVersionData["consents"];

    const result = validateDocument(draft);
    expect(result.ok).toBe(false);
    for (const key of [
      "mock_data_notice",
      "reviewer_terms",
      "clinical_review_terms",
      "admin_terms",
      "participant_privacy_notice",
    ]) {
      expect(result.errors).toContainEqual(
        expect.objectContaining({ code: "MISSING_CONSENT", message: expect.stringContaining(key) }),
      );
    }
  });
});
