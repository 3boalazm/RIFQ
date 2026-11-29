import { describe, expect, it } from "vitest";
import {
  ASSESSMENT_VERSION_ID,
  contentHash,
  versionPayload,
} from "../../src/versions/seed-payload";
import { knownItemKeys, itemTypeMatchesKey } from "../../src/review/item-keys";

describe("assessment version payload", () => {
  const payload = versionPayload();
  // The seed is typed as an open record; read the blocks this suite asserts on.

  it("keeps the seed's identity and does not modify clinical data", () => {
    expect(payload.meta.name).toBe(ASSESSMENT_VERSION_ID);
    // 21 rules as shipped in the seed (R01–R21, no R22).
    expect((payload as unknown as { rules: unknown[] }).rules).toHaveLength(21);
  });

  it("hashes deterministically regardless of key order", () => {
    expect(contentHash({ a: 1, b: { c: 2, d: 3 } })).toBe(contentHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });

  it("pins consent texts into the version", () => {
    const consents = (
      payload as unknown as { consents: { consentKey: string; textVersion: string }[] }
    ).consents;
    expect(consents.map((c) => c.consentKey)).toContain("mock_data_notice");
    expect(consents.every((c) => /^\d{4}-\d{2}-\d{2}\.\d+$/.test(c.textVersion))).toBe(true);
  });
});

describe("item keys are validated against the pinned version", () => {
  const keys = knownItemKeys(versionPayload() as unknown as Parameters<typeof knownItemKeys>[0]);

  it("knows seed rule and advice keys", () => {
    expect(keys.has("rule:R12")).toBe(true);
    expect(keys.has("advice:R12")).toBe(true);
    expect(keys.has("rule:R99")).toBe(false);
  });

  it("knows item, stage and threshold keys", () => {
    expect(keys.has("item:severity.mood.q3")).toBe(true);
    expect(keys.has("item:impact.rel.q1")).toBe(true);
    expect(keys.has("item:icd.i4")).toBe(true);
    expect(keys.has("item:moral.q2")).toBe(true);
    expect(keys.has("stage:3")).toBe(true);
    expect(keys.has("threshold:relapse")).toBe(false); // relapse is a rule condition, not a threshold key
    expect(keys.has("threshold:icd")).toBe(true);
    expect(keys.has("item:severity.unknown.q1")).toBe(false);
  });

  it("rejects a mismatched item type", () => {
    expect(itemTypeMatchesKey("rule", "rule:R05")).toBe(true);
    expect(itemTypeMatchesKey("rule", "item:severity.mood.q1")).toBe(false);
    expect(itemTypeMatchesKey("item", "item:severity.mood.q1")).toBe(true);
    expect(itemTypeMatchesKey("advice", "advice:R05")).toBe(true);
    expect(itemTypeMatchesKey("stage", "stage:2")).toBe(true);
    expect(itemTypeMatchesKey("threshold", "threshold:stage3")).toBe(true);
  });
});
