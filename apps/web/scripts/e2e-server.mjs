#!/usr/bin/env node
/**
 * Builds and serves the app for the AT-01 run in mock API mode: the MSW worker intercepts every
 * `/api/*` call in the browser, so the e2e test needs no backend and no database.
 *
 * `NEXT_PUBLIC_API_MODE` is **inlined at build time** by Next, so setting it at `next start` does
 * nothing: the build below is the only thing that turns the mocks on (review finding 1 of AT-01 —
 * every test 404'd because the served build was made without it). The build goes to its own dist
 * dir so it never overwrites the real `.next`, and the browser binary's absence is reported here
 * once instead of four times as a timeout.
 *
 * Default port 3100 keeps a developer's `next dev` on 3000 untouched.
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const port = process.env.E2E_PORT ?? "3100";
const distDir = process.env.E2E_DIST_DIR ?? ".next-e2e";
// Resolve the app's own `next` binary (pnpm keeps it under apps/web/node_modules).
const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");

if (spawnSync(process.execPath, [nextBin, "--version"], { stdio: "ignore" }).status !== 0) {
  console.error(`e2e: cannot run ${nextBin} — is the workspace installed?`);
  process.exit(1);
}

// Next rewrites `next-env.d.ts` to reference the build dir's route types; with a second dist dir
// that turns into a dirty working tree on every run. Restored below.
const nextEnv = path.join(process.cwd(), "next-env.d.ts");
const nextEnvBefore = spawnSync("git", ["show", "HEAD:apps/web/next-env.d.ts"], {
  cwd: process.cwd(),
  encoding: "utf8",
});
function restoreNextEnv() {
  if (nextEnvBefore.status !== 0) return;
  try {
    const now = readFileSync(nextEnv, "utf8");
    if (now !== nextEnvBefore.stdout) writeFileSync(nextEnv, nextEnvBefore.stdout);
  } catch {
    // Missing file: nothing to restore.
  }
}
process.on("exit", restoreNextEnv);

/**
 * `NEXT_PUBLIC_PARTICIPANT_SURFACE=on` belongs to the TEST bundle only: the shipped review image is
 * built without it, so its participant screens stay unreachable (ARENA-005b addendum 7). The e2e
 * needs them on to walk the flow against MSW.
 */
console.log(
  `e2e: building the mock-API bundle into ${distDir} (NEXT_PUBLIC_API_MODE=mock, participant surface on)`,
);
const built = spawnSync(process.execPath, [nextBin, "build"], {
  stdio: "inherit",
  cwd: process.cwd(),
  env: {
    ...process.env,
    NEXT_PUBLIC_API_MODE: "mock",
    NEXT_PUBLIC_PARTICIPANT_SURFACE: "on",
    NEXT_DIST_DIR: distDir,
    NODE_ENV: "production",
  },
});
if (built.status !== 0) {
  console.error("e2e: build failed — the suite cannot run against a stale or api-mode build");
  process.exit(built.status ?? 1);
}

const child = spawn(
  process.execPath,
  [nextBin, "start", "--port", port, "--hostname", "127.0.0.1"],
  {
    stdio: "inherit",
    cwd: process.cwd(),
    // Same env as the build: `next start` must serve the directory that was just built.
    env: {
      ...process.env,
      NEXT_PUBLIC_API_MODE: "mock",
      NEXT_PUBLIC_PARTICIPANT_SURFACE: "on",
      NEXT_DIST_DIR: distDir,
      NODE_ENV: "production",
    },
  },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => process.exit(code ?? 0));
