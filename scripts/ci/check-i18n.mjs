#!/usr/bin/env node
// ARENA-MASTER 012 (release hardening): i18n completeness. Arabic is the reference catalog (D18),
// so every key the web and mobile code asks for must exist in it — a missing key renders as the
// raw key string on screen. Checks, over apps/web/src and apps/mobile/src (each root must exist,
// be readable, and contain calls — a missing tree never passes silently):
//   1. t() (found by parsing each file with the TypeScript compiler) is only ever called with a
//      string literal key; a template or computed key is refused
//      (a family check cannot prove each member exists — map a finite set to literal t() calls,
//      typed with `satisfies Record<Union, …>`, as the call sites do);
//   2. every literal key exists in the Arabic catalog, with a non-empty value;
//   3. every English value uses exactly the placeholders of its Arabic value (English is partial
//      and falls back to Arabic, but a key it does carry must interpolate the same variables).
// Needs the built catalogs (pnpm --filter @masaha/i18n build). Prints problems, exits 1 on any.
//
// Usage: node scripts/ci/check-i18n.mjs [repo-root]   (MASAHA_I18N_CATALOGS: alternative dist dir)
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.resolve(process.argv[2] ?? ".");
const catalogs = process.env.MASAHA_I18N_CATALOGS ?? path.join(root, "packages/i18n/dist/index.js");
const { CATALOGS } = await import(pathToFileURL(catalogs).href);
const ar = CATALOGS.ar;
const en = CATALOGS.en;

const problems = [];
const ROOTS = ["apps/web/src", "apps/mobile/src"];
const files = new Map(ROOTS.map((r) => [r, []]));
const walk = (rel, dir) => {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (error) {
    problems.push(`${path.relative(root, dir) || "."}: cannot be read (${error.code ?? error.name})`);
    return;
  }
  for (const name of entries) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(rel, full);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) files.get(rel).push(full);
  }
};
for (const r of ROOTS) walk(r, path.join(root, r));

const counts = {};
for (const [r, list] of files) {
  counts[r] = 0;
  for (const file of list) {
    const text = readFileSync(file, "utf8");
    // Parsed, not pattern-matched: every call whose callee is the identifier `t` (whatever the
    // spacing), never text inside comments or strings.
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
        const at = `${path.relative(root, file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
        const arg = node.arguments[0];
        if (!arg || !ts.isStringLiteral(arg)) {
          problems.push(`${at}: t() called with a non-literal key (${arg ? arg.getText(sf).slice(0, 40) : "nothing"}) — use literal keys`);
        } else {
          counts[r] += 1;
          const key = arg.text;
          if (!(key in ar)) problems.push(`${at}: "${key}" is not in the Arabic catalog`);
          else if (!ar[key].trim()) problems.push(`${at}: "${key}" is empty in the Arabic catalog`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  if (counts[r] === 0) problems.push(`${r}: no t("…") calls found (missing or wrong tree)`);
}

const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
for (const [key, value] of Object.entries(en)) {
  if (!(key in ar)) problems.push(`en: "${key}" has no Arabic reference`);
  else if (vars(value) !== vars(ar[key])) {
    problems.push(`en: "${key}" uses {${vars(value)}} but the Arabic value uses {${vars(ar[key])}}`);
  }
}

for (const p of problems) console.log(`FAIL: ${p}`);
if (problems.length === 0) {
  console.log(
    `ok: i18n complete — ${Object.entries(counts).map(([r, n]) => `${n} keys in ${r}`).join(", ")} resolve in the Arabic catalog; English placeholders match`,
  );
}
process.exit(problems.length === 0 ? 0 : 1);
