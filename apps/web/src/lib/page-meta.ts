import { ar } from "@masaha/i18n";

/**
 * Page title must not reveal the topic (design-guidelines §11). The product name رِفق / RIFQ (D1,
 * owner 2026-11-29) is neutral, so it leads the title; it comes from the catalog's `app.title`.
 * Kept in one place so every screen shares the same value.
 */
export const DEMO_REVIEW_TITLE = `${ar["app.title"]} · مراجعة مبدئية`;
