import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootApp, recordMigrations, resetDatabase, sql } from "./harness";

/**
 * Readiness against a real PostgreSQL. The "database down" case is a real closed port, not a
 * stubbed failure: it is the same error path Compose healthchecks and deploy.sh will see.
 */
// Every migration this build ships, read from disk: a hard-coded list went stale the moment a
// second migration landed (0002) and readiness then correctly reported "pending".
const MIGRATIONS = readdirSync(path.join(__dirname, "..", "..", "prisma", "migrations"), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

describe("GET /api/health/ready (real PostgreSQL)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    await resetDatabase();
    app = await bootApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await recordMigrations(MIGRATIONS);
  });

  it('is 200 with migrations "match" when the DB is up and current', async () => {
    const response = await fetchFrom(app, "/api/health/ready");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok", version: "dev", migrations: "match" });
  });

  it("is 503 pending when the ledger holds some other migration only", async () => {
    await recordMigrations(["0000_older_migration"]);
    const response = await fetchFrom(app, "/api/health/ready");
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ status: "not_ready", migrations: "pending" });
  });

  it("is 503 pending when no migration has finished at all (empty ledger)", async () => {
    await recordMigrations([]);
    const response = await fetchFrom(app, "/api/health/ready");
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ status: "not_ready", migrations: "pending" });
  });

  it("is 503 pending when the image ships a migration the ledger has not finished", async () => {
    // Simulate an image that ships two migrations while the database only finished the first:
    // readiness reads the shipped set from `prisma/migrations` next to the process, so the test
    // points the process at a directory that holds both.
    const dir = mkdtempSync(path.join(tmpdir(), "masaha-migrations-"));
    const original = process.cwd();
    try {
      for (const name of [...MIGRATIONS, "0002_second_migration"]) {
        mkdirSync(path.join(dir, "prisma/migrations", name), { recursive: true });
        writeFileSync(path.join(dir, "prisma/migrations", name, "migration.sql"), "-- test\n");
      }
      process.chdir(dir);
      await recordMigrations(MIGRATIONS);

      const response = await fetchFrom(app, "/api/health/ready");
      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({ status: "not_ready", migrations: "pending" });

      // Once the second one finishes, the same build reports match.
      await recordMigrations([...MIGRATIONS, "0002_second_migration"]);
      const after = await fetchFrom(app, "/api/health/ready");
      expect(after.status).toBe(200);
      expect(after.body).toMatchObject({ status: "ok", migrations: "match" });
    } finally {
      process.chdir(original);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores a started-but-unfinished row for a migration the image does not ship", async () => {
    // Extra rows are not a readiness problem; only the shipped set is compared.
    await sql(
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
       VALUES (gen_random_uuid()::text, repeat('0', 64), NULL, '0000_unrelated', 0)`,
    );
    const response = await fetchFrom(app, "/api/health/ready");
    expect(response.status).toBe(200);
    expect(response.body.migrations).toBe("match");
  });

  it("returns 503 not_ready when the database is down", async () => {
    // 127.0.0.1:1 is guaranteed closed: a genuine connection refusal through the pg adapter.
    const deadApp = await bootApp("postgresql://masaha:dev-only-not-secret@127.0.0.1:1/masaha_dev");
    try {
      const response = await fetchFrom(deadApp, "/api/health/ready");
      expect(response.status).toBe(503);
      expect(response.body.status).toBe("not_ready");
      // An unreachable database cannot answer for its ledger: "unknown", not a guess.
      expect(response.body.migrations).toBe("unknown");
    } finally {
      await deadApp.close();
    }
  });
});

async function fetchFrom(
  app: INestApplication,
  url: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = (await import("supertest")).default;
  const response = await request(app.getHttpServer()).get(url);
  return { status: response.status, body: response.body as Record<string, unknown> };
}
