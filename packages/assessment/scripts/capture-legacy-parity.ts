/**
 * Captures what main@74c1008 computed for the pre-questions seed, for `legacy-parity.test.ts`.
 *
 * Usage (from this repo, with a checkout of 74c1008 at <main>):
 *   tsx packages/assessment/scripts/capture-legacy-parity.ts <main>/packages/assessment/src/index.ts \
 *     tests/fixtures/assessment-v0-pre-questions.json tests/fixtures/legacy-parity-74c1008.json
 *
 * The library under capture is imported from the path given, never from this package.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { computeLegacyParity } from "../test/legacy-parity.harness.js";

const [libPath, seedPath, outPath] = process.argv.slice(2);
if (!libPath || !seedPath || !outPath) {
  throw new Error("usage: capture-legacy-parity <lib index.ts> <seed.json> <out.json>");
}
const lib = await import(pathToFileURL(path.resolve(libPath)).href);
const seed = JSON.parse(readFileSync(seedPath, "utf8"));
const parity = computeLegacyParity(lib as unknown as Parameters<typeof computeLegacyParity>[0], seed);
writeFileSync(
  outPath,
  `${JSON.stringify({ capturedFrom: "main@74c1008", seed: path.basename(seedPath), ...parity }, null, 2)}\n`,
);
console.log(`captured ${parity.cases.length} cases, ${parity.questionnaire.m.length} items`);
