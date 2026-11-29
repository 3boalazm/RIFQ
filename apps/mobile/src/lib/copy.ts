import { createTranslator } from "@masaha/i18n";

/** Arabic is the reference catalog (D18); English falls back to it when a key is missing. */
export const t = createTranslator("ar");
