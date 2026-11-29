import { createTranslator } from "@masaha/i18n";

/**
 * The UI copy accessor. Arabic is the reference catalog (D18); `createTranslator` falls back to it
 * when a key is missing from another catalog, and returns the key itself if it exists nowhere —
 * which the e2e's copy check catches, rather than silently rendering an empty string.
 */
export const t = createTranslator("ar");
