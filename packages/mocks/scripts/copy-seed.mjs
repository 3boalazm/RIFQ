#!/usr/bin/env node
/**
 * Stages the canonical seed for the mocks package. `data/assessment-v0.json` is owned by the
 * clinical owner and must not be duplicated in git, so it is copied into `src/data/` (gitignored)
 * before every build/test/typecheck that needs it.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sources = ["assessment-v0.json", "assessment-v1.additions.json"];
const targetDir = path.resolve(here, "../src/data");

mkdirSync(targetDir, { recursive: true });
for (const name of sources) copyFileSync(path.resolve(here, "../../../data", name), path.join(targetDir, name));
