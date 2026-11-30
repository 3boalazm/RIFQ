// Turns docs/design/tokens.json (single source of truth) into CSS variables + typed TS.
// Never hard-code colours in components: use these variables (design-guidelines §2).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const src = path.join(repoRoot, "docs/design/tokens.json");
const check = process.argv.includes("--check");

const tokens = JSON.parse(readFileSync(src, "utf8"));

/** Resolve the OLED theme, which extends dark and overrides a few roles. */
function theme(name) {
  const base = name === "oled" ? { ...tokens.color.dark } : { ...tokens.color[name] };
  if (name === "oled") Object.assign(base, tokens.color.oled);
  delete base.extends;
  return base;
}

/** Glass, glow and orb effects (D58): rgba values, kept out of `color` so the mobile mirror stays hex. */
function effects(name) {
  const fx = tokens.effect ?? {};
  return name === "oled" ? { ...fx.dark, ...fx.oled } : { ...fx[name] };
}

function varName(group, key) {
  return `--${group}-${key}`;
}

const lines = [
  "/* AUTO-GENERATED from docs/design/tokens.json — RIFQ 2.0 (D58). Do not edit by hand. */",
];

// Typography is theme independent.
const typeVars = [];
for (const [key, t] of Object.entries(tokens.type)) {
  typeVars.push(`  ${varName("type", key + "-size")}: ${t.size};`);
  typeVars.push(`  ${varName("type", key + "-lh")}: ${t.lineHeight};`);
  typeVars.push(`  ${varName("type", key + "-weight")}: ${t.weight};`);
  typeVars.push(
    `  ${varName("type", key + "-family")}: ${t.family === "display" ? "var(--font-display)" : "var(--font-ui)"};`,
  );
  if (t.mobile) typeVars.push(`  ${varName("type", key + "-size-mobile")}: ${t.mobile};`);
}
const spaceVars = Object.entries(tokens.space).map(([k, v]) => `  ${varName("space", k)}: ${v};`);
const radiusVars = Object.entries(tokens.radius).map(
  ([k, v]) => `  ${varName("radius", k)}: ${v};`,
);
const motionVars = Object.entries(tokens.motion).map(
  ([k, v]) => `  ${varName("motion", k)}: ${v};`,
);
const layoutVars = [
  `  ${varName("layout", "max-width")}: ${tokens.layout.maxWidth};`,
  `  ${varName("layout", "reading-width")}: ${tokens.layout.readingWidth};`,
  `  ${varName("layout", "touch-target")}: ${tokens.layout.touchTarget};`,
  `  ${varName("layout", "button-height")}: ${tokens.layout.buttonHeight};`,
];
const shadowVars = [
  `  ${varName("shadow", "1")}: ${tokens.shadow["1"]};`,
  `  ${varName("shadow", "2")}: ${tokens.shadow["2"]};`,
];

// The scale (type, space, radius, motion, layout, shadow) is theme independent and belongs in
// `:root`. It used to be appended after the last theme block, i.e. inside `[data-theme="oled"]`,
// so in the default light theme every `p-6`, `gap-4`, `rounded-lg` and `text-body` resolved to an
// undefined variable and the reviewer screens rendered unspaced.
lines.push(":root {");
lines.push(`  --font-display: "${tokens.font.display.family}", system-ui, sans-serif;`);
lines.push(`  --font-ui: "${tokens.font.ui.family}", system-ui, sans-serif;`);
if (tokens.font.dots) lines.push(`  --font-dots: "${tokens.font.dots.family}", ui-monospace, monospace;`);
lines.push("  --font-numeric-variant: tabular-nums;");
lines.push(...Object.entries(theme("light")).map(([k, v]) => `  ${varName("color", k)}: ${v};`));
lines.push(...Object.entries(effects("light")).map(([k, v]) => `  ${varName("effect", k)}: ${v};`));
lines.push(...typeVars, ...spaceVars, ...radiusVars, ...motionVars, ...layoutVars, ...shadowVars);
lines.push("}");
for (const name of ["dark", "oled"]) {
  const block = [
    ...Object.entries(theme(name)).map(([k, v]) => `  ${varName("color", k)}: ${v};`),
    ...Object.entries(effects(name)).map(([k, v]) => `  ${varName("effect", k)}: ${v};`),
  ];
  lines.push(
    "",
    `/* ${name} theme (explicit attribute; OLED overrides only the surfaces) */`,
    `[data-theme="${name}"] {`,
    ...block,
    "}",
  );
}
lines.push("");
lines.push("@media (prefers-reduced-motion: reduce) {");
lines.push("  :root { --motion-fast: 0ms; --motion-base: 0ms; --motion-slow: 0ms; }");
lines.push("}");

const css = lines.join("\n") + "\n";
// Guard: every theme-independent variable must be declared in the `:root` block itself.
{
  const rootBlock = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  const scale = [...typeVars, ...spaceVars, ...radiusVars, ...motionVars, ...layoutVars, ...shadowVars];
  const missing = scale.map((l) => l.trim().split(":")[0]).filter((v) => !rootBlock.includes(`${v}:`));
  if (missing.length) {
    console.error(`ui-tokens: scale variables outside :root: ${missing.join(", ")}`);
    process.exit(1);
  }
}


const ts = `// AUTO-GENERATED from docs/design/tokens.json — do not edit by hand.
export const THEMES = ["light", "dark", "oled"] as const;
export type Theme = (typeof THEMES)[number];

export const COLOR_ROLES = [
${Object.keys(theme("light"))
  .map((k) => `  "${k}",`)
  .join("\n")}
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

export const TYPE_SCALE = [
${Object.keys(tokens.type)
  .map((k) => `  "${k}",`)
  .join("\n")}
] as const;
export type TypeScale = (typeof TYPE_SCALE)[number];

/** Storage key for the theme preference (device-local only). */
export const THEME_STORAGE_KEY = "masaha.theme";

/** Design system version implemented by this package. */
export const DESIGN_VERSION = "RIFQ 2.0";
`;

// Tracked outputs live under src/ so `--check` compares against a committed file
// (dist/ is gitignored and does not exist on a clean checkout).
const files = [
  [path.join(pkgRoot, "src/tokens.css"), css],
  [path.join(pkgRoot, "src/index.ts"), ts],
  [path.join(pkgRoot, "src/tokens.gen.json"), JSON.stringify(tokens, null, 2) + "\n"],
];

let stale = false;
for (const [file, content] of files) {
  if (check) {
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (current !== content) {
      stale = true;
      console.error(`stale: ${path.relative(repoRoot, file)}`);
    }
  } else {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    // dist/ only exists after a build; keep it in sync when it does.
    if (file === path.join(pkgRoot, "src/tokens.css")) {
      mkdirSync(path.join(pkgRoot, "dist"), { recursive: true });
      writeFileSync(path.join(pkgRoot, "dist/tokens.css"), content);
    }
  }
}
if (check) {
  if (stale) process.exit(1);
  console.log("ui tokens are up to date");
} else {
  console.log("ui tokens generated");
}
