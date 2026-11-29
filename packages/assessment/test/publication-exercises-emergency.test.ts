import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONSENT_TEXTS, validateDocument } from "../src/index.js";
import type { AssessmentVersionData } from "../src/types.js";

const root = path.resolve(__dirname, "../../..");
const v0 = JSON.parse(
  readFileSync(path.join(root, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;
const additions = JSON.parse(
  readFileSync(path.join(root, "data/assessment-v1.additions.json"), "utf8"),
) as Record<string, unknown>;
const v1 = { ...v0, ...additions, consents: [...CONSENT_TEXTS] } as AssessmentVersionData;

describe("conditional publication validation for exercises and emergency tools", () => {
  it("keeps legacy content without the new lists serveable", () => {
    expect(validateDocument({ ...v0, consents: [...CONSENT_TEXTS] }).ok).toBe(true);
  });

  it("accepts the v1 placeholders without treating absent text as publish-blocking", () => {
    expect(validateDocument(v1).ok).toBe(true);
    const allSteps = [
      ...(v1.exercises ?? []).flatMap(
        (exercise) => (exercise as { steps: { text: string | null }[] }).steps,
      ),
      ...(
        v1.emergency as {
          tools: {
            steps?: { text: string | null }[];
            faithVariants?: Record<string, { steps: { text: string | null }[] }>;
          };
        }
      ).tools.flatMap((tool) => [
        ...(tool.steps ?? []),
        ...Object.values(tool.faithVariants ?? {}).flatMap((variant) => variant.steps),
      ]),
    ];
    expect(allSteps.every((step) => step.text === null)).toBe(true);
  });

  it("refuses duplicate keys with a position-only message", () => {
    const bad = structuredClone(v1) as AssessmentVersionData;
    (bad.exercises as { key: string }[])[1]!.key = (bad.exercises as { key: string }[])[0]!.key;
    const issues = validateDocument(bad).errors.filter(
      (issue) => issue.itemKey === "structure:exercises",
    );
    expect(
      issues.some((issue) => issue.message.includes("#1") && !issue.message.includes("recovery.")),
    ).toBe(true);
  });

  it("requires one reminder and a valid islam faith option when emergency content is present", () => {
    const bad = structuredClone(v1) as AssessmentVersionData;
    const emergency = bad.emergency as {
      faithOptions: { key: string }[];
      tools: { kind: string }[];
    };
    emergency.faithOptions = [];
    emergency.tools = emergency.tools.filter((tool) => tool.kind !== "reminder");
    const errors = validateDocument(bad).errors;
    expect(errors.some((issue) => issue.itemKey === "structure:faithOptions")).toBe(true);
    expect(errors.some((issue) => issue.message.includes("exactly one reminder"))).toBe(true);
  });
});
