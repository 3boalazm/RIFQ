// AUTO-GENERATED from docs/design/tokens.json — do not edit by hand.
export const THEMES = ["light", "dark", "oled"] as const;
export type Theme = (typeof THEMES)[number];

export const COLOR_ROLES = [
  "bg",
  "surface",
  "surface-2",
  "line",
  "ink",
  "ink-2",
  "ink-3",
  "primary",
  "primary-hover",
  "on-primary",
  "primary-soft",
  "accent",
  "accent-fill",
  "on-accent",
  "success",
  "warning",
  "danger",
  "focus",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

export const TYPE_SCALE = [
  "display",
  "h1",
  "h2",
  "h3",
  "body-lg",
  "body",
  "small",
  "caption",
] as const;
export type TypeScale = (typeof TYPE_SCALE)[number];

/** Storage key for the theme preference (device-local only). */
export const THEME_STORAGE_KEY = "masaha.theme";

/** Design system version implemented by this package. */
export const DESIGN_VERSION = "RIFQ 2.0";
