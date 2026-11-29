import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CONSENT_TEXTS, participantServingIssues, type AssessmentVersionData } from "../src/index.js";

const root = path.resolve(__dirname, "../../..");
const v0 = JSON.parse(
  readFileSync(path.join(root, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;
const additions = JSON.parse(
  readFileSync(path.join(root, "data/assessment-v1.additions.json"), "utf8"),
) as Record<string, unknown>;
const seedV1 = { ...v0, ...additions, consents: [...CONSENT_TEXTS] } as AssessmentVersionData;

function withArticles(articles: unknown, includeFaith = true): AssessmentVersionData {
  const base = structuredClone(seedV1) as unknown as Record<string, unknown>;
  if (includeFaith) {
    base.emergency = {
      faithOptions: [
        { key: "islam", title: "خيار تجريبي ١" },
        { key: "general", title: "خيار تجريبي ٢" },
      ],
      tools: [
        { key: "rem", kind: "reminder", title: "تذكير", steps: [] },
        {
          key: "faith-tool",
          kind: "faith",
          title: "أداة",
          faithVariants: {
            islam: { steps: [{ text: null }] },
            general: { steps: [{ text: null }] },
          },
        },
      ],
    };
  } else {
    delete base.emergency;
  }
  base.articles = articles;
  return base as unknown as AssessmentVersionData;
}

describe("participantServingIssues — articles (ARENA-009)", () => {
  it("accepts a version without articles (v1 immutable)", () => {
    expect(participantServingIssues(seedV1)).toEqual([]);
  });

  it("accepts valid articles with null and non-blank paragraphs", () => {
    const data = withArticles([
      {
        key: "art-1",
        title: "مقال تجريبي ١",
        language: "ar",
        stage: null,
        faith: null,
        readingMinutes: 2,
        paragraphs: ["نص تجريبي للاختبار", null],
      },
      {
        key: "art-2",
        title: "مقال تجريبي ٢",
        language: "ar",
        stage: 2,
        faith: "islam",
        readingMinutes: 10,
        paragraphs: [null],
      },
    ]);
    expect(participantServingIssues(data)).toEqual([]);
  });

  it("rejects bad keys, duplicate keys, blank titles, bad language, stage, minutes, paragraphs, and unoffered faith without leaking keys or text", () => {
    const data = withArticles([
      {
        key: "Bad Key!",
        title: "   ",
        language: "AR",
        stage: 4,
        faith: "unknown_faith",
        readingMinutes: 11,
        paragraphs: ["   ", "x".repeat(2001)],
      },
      {
        key: "secret-key-99",
        title: "مقال",
        language: "ar",
        stage: 0,
        faith: null,
        readingMinutes: 0,
        paragraphs: [],
      },
      {
        key: "secret-key-99",
        title: "مقال ٢",
        language: "ara",
        stage: 1,
        faith: null,
        readingMinutes: 3,
        paragraphs: [null],
      },
    ]);
    const issues = participantServingIssues(data);
    expect(issues.length).toBeGreaterThanOrEqual(9);
    const messages = issues.map((i) => i.message).join("\n");
    expect(messages).not.toContain("Bad Key!");
    expect(messages).not.toContain("unknown_faith");
    expect(messages).not.toContain("secret-key-99");
    expect(messages).toContain("#0");
    expect(messages).toContain("#2");
  });

  it("rejects non-null faith when emergency.faithOptions is absent", () => {
    const data = withArticles(
      [
        {
          key: "art-1",
          title: "مقال تجريبي ١",
          language: "ar",
          stage: null,
          faith: "islam",
          readingMinutes: 2,
          paragraphs: [null],
        },
      ],
      false,
    );
    const issues = participantServingIssues(data);
    expect(issues.some((i) => i.message.includes("#0"))).toBe(true);
  });
});
