import tokens from "@masaha/ui-tokens/tokens.json";

import { createContext, useContext } from "react";

export type ThemeMode = keyof typeof tokens.color;
export const SOURCE_PALETTE = tokens.color.light;
export function paletteFor(mode: ThemeMode) {
  const palette =
    mode === "oled" ? { ...tokens.color.dark, ...tokens.color.oled } : tokens.color[mode];
  return {
    bg: palette["bg"],
    surface: palette["surface"],
    surface2: palette["surface-2"],
    line: palette["line"],
    ink: palette["ink"],
    ink2: palette["ink-2"],
    ink3: palette["ink-3"],
    primary: palette["primary"],
    onPrimary: palette["on-primary"],
    primarySoft: palette["primary-soft"],
    accent: palette["accent"],
    accentFill: palette["accent-fill"],
    onAccent: palette["on-accent"],
    warning: palette["warning"],
    danger: palette["danger"],
    success: palette["success"],
  } as const;
}
export const colors = paletteFor("light");
export const ThemeContext = createContext({
  mode: "light" as ThemeMode,
  setMode: (_mode: ThemeMode): void => undefined,
});
export function useColors() {
  return paletteFor(useContext(ThemeContext).mode);
}

export const spacing = {
  1: parseFloat(tokens.space[1]),
  2: parseFloat(tokens.space[2]),
  3: parseFloat(tokens.space[3]),
  4: parseFloat(tokens.space[4]),
  5: parseFloat(tokens.space[5]),
  6: parseFloat(tokens.space[6]),
  8: parseFloat(tokens.space[8]),
};

export const radius = {
  sm: parseFloat(tokens.radius.sm),
  md: parseFloat(tokens.radius.md),
  lg: parseFloat(tokens.radius.lg),
  xl: parseFloat(tokens.radius.xl),
  pill: parseFloat(tokens.radius.pill),
};

function textStyle(key: keyof typeof tokens.type) {
  const spec = tokens.type[key];
  const fontSize = 16 * parseFloat(spec.size);
  return {
    fontSize,
    lineHeight: Math.round(fontSize * spec.lineHeight),
    fontFamily:
      spec.family === "display"
        ? spec.weight === 700
          ? "NotoNaskhArabic_700Bold"
          : "NotoNaskhArabic_600SemiBold"
        : spec.weight === 500
          ? "IBMPlexSansArabic_500Medium"
          : "IBMPlexSansArabic_400Regular",
  };
}

export const type = {
  h1: textStyle("h1"),
  h2: textStyle("h2"),
  h3: textStyle("h3"),
  body: textStyle("body"),
  small: textStyle("small"),
  caption: textStyle("caption"),
};

/** D58: large Latin numerals (streaks, timers) in the dotted Doto face, as on the web. */
export const NUMERAL_FONT = "Doto_900Black";

export const TOUCH_TARGET = parseFloat(tokens.layout.buttonHeight);
