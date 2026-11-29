import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * The migrations this build ships. The published image contains `prisma/migrations` (see
 * apps/api/Dockerfile: `pnpm deploy` copies it), so readiness can answer "is the database at
 * least as new as this image?" without talking to a registry.
 */
export function expectedMigrations(startDir: string = process.cwd()): string[] {
  const candidates = [
    path.join(startDir, "prisma/migrations"),
    // Running from the repository root (tests, `pnpm dev --filter api`).
    path.join(startDir, "apps/api/prisma/migrations"),
  ];
  const dir = candidates.find((candidate) => existsSync(candidate));
  if (!dir) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Reads the migration checksums baked into this build (used only for diagnostics). */
export function shippedMigrationChecksums(startDir: string = process.cwd()): Map<string, string> {
  const checksums = new Map<string, string>();
  for (const migration of expectedMigrations(startDir)) {
    for (const base of [
      path.join(startDir, "prisma/migrations"),
      path.join(startDir, "apps/api/prisma/migrations"),
    ]) {
      const file = path.join(base, migration, "migration.sql");
      if (existsSync(file)) {
        checksums.set(migration, readFileSync(file, "utf8").length.toString(10));
        break;
      }
    }
  }
  return checksums;
}
