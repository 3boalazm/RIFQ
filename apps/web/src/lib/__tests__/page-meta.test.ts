import { describe, expect, it } from "vitest";
import { DEMO_REVIEW_TITLE } from "@/lib/page-meta";
import { FORBIDDEN_UI_TERMS, ar, en } from "@masaha/i18n";

describe("neutral page title (design-guidelines §11)", () => {
  it("does not reveal the topic", () => {
    expect(DEMO_REVIEW_TITLE).not.toMatch(/إباح|جنس|إدمان|porn/i);
    expect(DEMO_REVIEW_TITLE).toContain("مراجعة");
  });

  it("carries the product name from the catalog (D1: رِفق / RIFQ)", () => {
    expect(DEMO_REVIEW_TITLE.startsWith("رِفق")).toBe(true);
    expect(ar["app.title"]).toBe("رِفق");
    expect(en["app.title"]).toBe("RIFQ");
  });
});

describe("reviewer copy (AGENTS §11)", () => {
  const copy = Object.entries(ar);

  it("never uses a clinical verdict word in product chrome", () => {
    const offenders = copy.filter(([, value]) =>
      FORBIDDEN_UI_TERMS.some((term) => value.includes(term)),
    );
    expect(offenders.map(([key]) => key)).toEqual([]);
  });

  it("labels every review surface as experimental", () => {
    expect(ar["review.banner"]).toContain("تجريبي");
    expect(ar["review.banner"]).toContain("افتراضية");
  });
});
