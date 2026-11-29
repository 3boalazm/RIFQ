import { describe, expect, it } from "vitest";
import {
  pendingConsentsFor,
  requiredConsentKeys,
  type ConsentDefinition,
} from "../../src/auth/consent-policy";

const definitions: ConsentDefinition[] = [
  {
    consentKey: "mock_data_notice",
    textVersion: "2026-11-19.1",
    title: "",
    body: "",
    required: true,
  },
  {
    consentKey: "reviewer_terms",
    textVersion: "2026-11-19.1",
    title: "",
    body: "",
    required: true,
  },
];

describe("consent policy (review finding 3)", () => {
  it("derives the required keys from the roles, not the other way round", () => {
    expect(requiredConsentKeys(["reviewer"])).toEqual(["mock_data_notice", "reviewer_terms"]);
    expect(requiredConsentKeys(["owner"])).toEqual([]);
    expect(requiredConsentKeys(["reviewer", "clinical_approver"])).toEqual([
      "mock_data_notice",
      "reviewer_terms",
      "clinical_review_terms",
    ]);
  });

  it("counts an acceptance of the current wording", () => {
    expect(
      pendingConsentsFor(
        ["reviewer"],
        [
          { consentKey: "mock_data_notice", textVersion: "2026-11-19.1", accepted: true },
          { consentKey: "reviewer_terms", textVersion: "2026-11-19.1", accepted: true },
        ],
        definitions,
      ),
    ).toEqual([]);
  });

  it("does not count an acceptance of an older wording", () => {
    // The finding: the key was accepted, the *text* was not. Checking the key alone unlocked routes.
    expect(
      pendingConsentsFor(
        ["reviewer"],
        [
          { consentKey: "mock_data_notice", textVersion: "2026-11-19.1", accepted: true },
          { consentKey: "reviewer_terms", textVersion: "2025-01-01.1", accepted: true },
        ],
        definitions,
      ),
    ).toEqual(["reviewer_terms"]);
  });

  it("does not count a rejected or withdrawn acceptance", () => {
    expect(
      pendingConsentsFor(
        ["reviewer"],
        [
          { consentKey: "mock_data_notice", textVersion: "2026-11-19.1", accepted: false },
          { consentKey: "reviewer_terms", textVersion: "2026-11-19.1", accepted: true },
        ],
        definitions,
      ),
    ).toEqual(["mock_data_notice"]);
  });

  it("treats an account with no staff role as a participant", () => {
    // D35: participants are identified by having no staff role. `user` is not a staff role — it
    // is NEVER_INVITABLE and no role row is ever written for its accounts.
    expect(requiredConsentKeys([])).toEqual(["participant_privacy_notice"]);
    expect(requiredConsentKeys(["user"])).toEqual(["participant_privacy_notice"]);
    expect(requiredConsentKeys(["reviewer", "user"])).toEqual([
      "mock_data_notice",
      "reviewer_terms",
    ]);
  });

  it("accepts the participant notice as pending until the CURRENT textVersion is accepted", () => {
    const definitions = [
      {
        consentKey: "participant_privacy_notice",
        textVersion: "2026-11-28.1",
        title: "",
        body: "",
        required: true,
      },
    ];
    const accepted = [
      { consentKey: "participant_privacy_notice", textVersion: "2026-11-28.1", accepted: true },
    ];
    expect(pendingConsentsFor([], [], definitions)).toEqual(["participant_privacy_notice"]);
    expect(pendingConsentsFor([], accepted, definitions)).toEqual([]);
    // A stale acceptance (older wording) does not count, exactly like a staff key.
    expect(
      pendingConsentsFor(
        [],
        [{ consentKey: "participant_privacy_notice", textVersion: "2026-11-22.0", accepted: true }],
        definitions,
      ),
    ).toEqual(["participant_privacy_notice"]);
  });

  it("keeps a required key pending when the published version does not define it", () => {
    expect(pendingConsentsFor(["reviewer"], [], [])).toEqual([
      "mock_data_notice",
      "reviewer_terms",
    ]);
  });
});
