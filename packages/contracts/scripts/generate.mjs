// Generates TypeScript types from the OpenAPI contract.
// CI runs `ac`: if the output differs from the committed file, the build fails (stale contract types).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const contract = path.join(repoRoot, "contracts/openapi/masaha-v0.yaml");
const outFile = path.join(pkgRoot, "src/generated/schema.d.ts");
const check = process.argv.includes("--check");

const header = `// AUTO-GENERATED from contracts/openapi/masaha-v0.yaml — do not edit by hand.
// Regenerate with: pnpm --filter @masaha/contracts generate
`;

const raw = execFileSync(
  process.execPath,
  [path.join(pkgRoot, "node_modules/openapi-typescript/bin/cli.js"), contract],
  { encoding: "utf8", cwd: pkgRoot },
);
const next = header + raw;

if (check) {
  const current = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
  if (current !== next) {
    console.error("contract types are stale: run `pnpm --filter @masaha/contracts generate`");
    process.exit(1);
  }
  console.log("contract types are up to date");
} else {
  writeFileSync(outFile, next);
  console.log(`wrote ${path.relative(repoRoot, outFile)}`);
}
