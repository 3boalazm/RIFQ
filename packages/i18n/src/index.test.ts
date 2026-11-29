import { describe, expect, it } from "vitest";
import { CATALOGS, createTranslator, FORBIDDEN_UI_TERMS, formatNumber } from "./index.js";

describe("i18n", () => {
  it("translates and interpolates", () => {
    const t = createTranslator("ar");
    expect(t("result.stageLabel", { stage: 2 })).toBe("المرحلة 2");
  });

  it("falls back to the Arabic reference catalog for missing English keys", () => {
    const t = createTranslator("en");
    expect(t("invites.title")).toBe("إدارة الدعوات");
    expect(t("login.title")).toBe("Sign in");
  });

  it("keeps the review banner exactly as specified", () => {
    expect(CATALOGS.ar["review.banner"]).toBe(
      "نسخة مراجعة · بيانات افتراضية · محتوى تجريبي غير معتمد",
    );
  });

  it("never puts forbidden clinical wording in product chrome", () => {
    // Clinical rule text comes from assessment data, never from the UI catalog.
    for (const [key, value] of Object.entries(CATALOGS.ar)) {
      for (const term of FORBIDDEN_UI_TERMS) {
        expect({ key, value, term, ok: !value.includes(term) }).toMatchObject({ ok: true });
      }
    }
  });

  it("formats numbers with latin digits", () => {
    expect(formatNumber(60, "ar")).toBe("60");
  });
});
