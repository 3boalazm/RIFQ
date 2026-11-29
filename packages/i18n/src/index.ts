import { ar } from "./messages/ar.js";
import { en } from "./messages/en.js";

export const LOCALES = ["ar", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "ar";
export const DIRECTION: Record<Locale, "rtl" | "ltr"> = { ar: "rtl", en: "ltr" };

export type Messages = Record<string, string>;
export const CATALOGS: Record<Locale, Messages> = { ar, en };

/**
 * Flat-key lookup shared by web and mobile.
 * Arabic is the reference catalog; English may be partial and falls back to Arabic (D18).
 */
export function createTranslator(locale: Locale, catalog: Messages = CATALOGS[locale]) {
  const fallback = CATALOGS[DEFAULT_LOCALE];
  return function t(key: string, vars?: Record<string, string | number>): string {
    const template = catalog[key] ?? fallback[key] ?? key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in vars ? String(vars[name]) : whole,
    );
  };
}

export type Translator = ReturnType<typeof createTranslator>;

/** Locale-aware number formatting. Latin digits by default (design-guidelines §3). */
export function formatNumber(
  value: number,
  locale: Locale,
  opts: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(locale === "ar" ? "ar-SA-u-nu-latn" : "en", opts).format(value);
}

export function formatDateTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(iso));
}

/** Keys the UI must never use (AGENTS §11: avoid «تشخيص» / «علاج» in product chrome). */
export const FORBIDDEN_UI_TERMS = ["تشخيص", "علاج", "مدمن"] as const;

export { ar, en };
