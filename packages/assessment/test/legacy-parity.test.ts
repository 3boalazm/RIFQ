import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as lib from "../src/index.js";
import { computeLegacyParity, type ParityLib } from "./legacy-parity.harness.js";

/**
 * Pinned attempts must never change behaviour when the seed changes (D25-1, review of PR #21).
 *
 * For a payload written before the D34 declarations (main's seed at 74c1008, verbatim), the current
 * package must serve exactly the questionnaire main served — every item key, kind, scale and option
 * code, in order, for both sexes — and feed the scorer exactly what main fed it, with the same
 * outcome. The expected side is `tests/fixtures/legacy-parity-74c1008.json`, captured by running
 * main's own code (`scripts/capture-legacy-parity.ts`), not written by hand. It includes a case whose
 * stored escalation answers fire R05.
 */
const repoRoot = path.resolve(__dirname, "../../..");
const read = (relative: string) => JSON.parse(readFileSync(path.join(repoRoot, relative), "utf8"));

describe("legacy pinned payload parity with main@74c1008", () => {
  const seed = read("tests/fixtures/assessment-v0-pre-questions.json");
  const expected = read("tests/fixtures/legacy-parity-74c1008.json");
  const actual = computeLegacyParity(lib as unknown as ParityLib, seed);

  it.each(["m", "f"])("serves the same questionnaire (%s)", (sex) => {
    expect(actual.questionnaire[sex]).toEqual(expected.questionnaire[sex]);
  });

  it.each(expected.cases.map((entry: { name: string }) => entry.name))(
    "feeds the scorer the same input and gets the same outcome (%s)",
    (name) => {
      const want = expected.cases.find((entry: { name: string }) => entry.name === name);
      const got = actual.cases.find((entry) => entry.name === name);
      expect(got).toEqual(want);
    },
  );

  it("still fires R05 from stored escalation answers", () => {
    const r05 = actual.cases.find((entry) => entry.name === "demo0-escalation-R05");
    expect(r05?.rules).toContain("R05");
    expect(r05?.profile.esc).toBe(4);
  });
});
