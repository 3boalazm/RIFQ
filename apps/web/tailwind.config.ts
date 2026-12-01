import type { Config } from "tailwindcss";

/**
 * Every colour resolves to a CSS variable generated from docs/design/tokens.json
 * (packages/ui-tokens). No hex literals in components (design-guidelines §2).
 */
/**
 * A token colour that also takes Tailwind's opacity modifier (`bg-danger/10`): plain `var()` colours
 * silently drop it, so the modifier is applied with `color-mix`. Without a modifier it is the token.
 */
const tint = (token: string) =>
  `color-mix(in srgb, var(${token}) calc(<alpha-value> * 100%), transparent)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: tint("--color-bg"),
        surface: tint("--color-surface"),
        surface2: tint("--color-surface-2"),
        line: tint("--color-line"),
        ink: tint("--color-ink"),
        ink2: tint("--color-ink-2"),
        ink3: tint("--color-ink-3"),
        primary: tint("--color-primary"),
        primaryHover: tint("--color-primary-hover"),
        onPrimary: tint("--color-on-primary"),
        primarySoft: tint("--color-primary-soft"),
        accent: tint("--color-accent"),
        accentFill: tint("--color-accent-fill"),
        onAccent: tint("--color-on-accent"),
        success: tint("--color-success"),
        warning: tint("--color-warning"),
        danger: tint("--color-danger"),
        focus: tint("--color-focus"),
        // D58 effects: frosted glass surfaces, their hairline, the warm glow and the orb highlight.
        glass: "var(--effect-glass)",
        glassLine: "var(--effect-glass-line)",
        glow: "var(--effect-glow)",
        orbHi: "var(--effect-orb-hi)",
      },
      fontFamily: {
        display: "var(--font-display)",
        ui: "var(--font-ui)",
        dots: "var(--font-dots)",
      },
      borderRadius: {
        sm: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
        pill: "var(--radius-pill)",
      },
      spacing: {
        1: "var(--space-1)",
        2: "var(--space-2)",
        3: "var(--space-3)",
        4: "var(--space-4)",
        5: "var(--space-5)",
        6: "var(--space-6)",
        8: "var(--space-8)",
        10: "var(--space-10)",
        12: "var(--space-12)",
        16: "var(--space-16)",
        20: "var(--space-20)",
        24: "var(--space-24)",
      },
      boxShadow: { 1: "var(--shadow-1)", 2: "var(--shadow-2)" },
      maxWidth: { content: "var(--layout-max-width)", reading: "var(--layout-reading-width)" },
      transitionTimingFunction: { quiet: "var(--motion-easing)" },
      // Type scale from the same tokens (design-guidelines §3); never a raw rem in a component.
      fontSize: {
        display: ["var(--type-display-size)", { lineHeight: "var(--type-display-lh)" }],
        h1: ["var(--type-h1-size)", { lineHeight: "var(--type-h1-lh)" }],
        h2: ["var(--type-h2-size)", { lineHeight: "var(--type-h2-lh)" }],
        h3: ["var(--type-h3-size)", { lineHeight: "var(--type-h3-lh)" }],
        "body-lg": ["var(--type-body-lg-size)", { lineHeight: "var(--type-body-lg-lh)" }],
        body: ["var(--type-body-size)", { lineHeight: "var(--type-body-lh)" }],
        small: ["var(--type-small-size)", { lineHeight: "var(--type-small-lh)" }],
        caption: ["var(--type-caption-size)", { lineHeight: "var(--type-caption-lh)" }],
      },
    },
  },
  plugins: [],
};

export default config;
