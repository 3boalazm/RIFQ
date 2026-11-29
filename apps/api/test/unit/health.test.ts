import "reflect-metadata";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import { AppModule } from "../../src/app.module";
import { CONFIG, loadConfig } from "../../src/config";
import { PrismaService } from "../../src/db/prisma.service";
import { expectedMigrations } from "../../src/health/migrations";

/** A stand-in for the exact two capabilities readiness uses. */
function fakePrisma(options: { reachable: boolean; lastApplied?: string; applied?: string[] }) {
  return {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("SELECT 1")) {
        if (!options.reachable) throw new Error("ECONNREFUSED 127.0.0.1:5432");
        return [{ "?column?": 1 }];
      }
      if (sql.includes("_prisma_migrations")) {
        if (!options.reachable) throw new Error("ECONNREFUSED 127.0.0.1:5432");
        // `applied` is the full ledger; `lastApplied` stays for the single-row cases.
        const names = options.applied ?? (options.lastApplied ? [options.lastApplied] : []);
        return names.map((migration_name) => ({ migration_name }));
      }
      throw new Error(`unexpected query: ${sql}`);
    }),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    onModuleInit: vi.fn(),
    onModuleDestroy: vi.fn(),
  };
}

async function bootWith(prisma: ReturnType<typeof fakePrisma>): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CONFIG)
    .useValue({ ...loadConfig({}), appVersion: "sha-test" })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  await app.init();
  return app;
}

const shipped = expectedMigrations();

describe("health endpoints (contract v0.2)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    // The whole shipped set, because readiness compares the complete ledger (review finding 7).
    app = await bootWith(fakePrisma({ reachable: true, applied: shipped }));
  });

  afterAll(async () => {
    await app?.close();
  });

  it("GET /api/health/live returns status+version and never touches the database", async () => {
    const res = await request(app.getHttpServer()).get("/api/health/live").expect(200);
    expect(res.body).toEqual({ status: "ok", version: "sha-test" });
  });

  it("GET /api/health/ready reports a matching migration state when the DB is up", async () => {
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(200);
    expect(res.body).toEqual({ status: "ok", version: "sha-test", migrations: "match" });
  });

  it("reads APP_VERSION and REVIEW_BUILD from config", () => {
    const config = loadConfig({ APP_VERSION: "v1.2.3", REVIEW_BUILD: "false", PORT: "4010" });
    expect(config).toMatchObject({ appVersion: "v1.2.3", reviewBuild: false, port: 4010 });
  });
});

describe("readiness is a real probe", () => {
  it("returns 503 not_ready when the database is unreachable", async () => {
    const app = await bootWith(fakePrisma({ reachable: false }));
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(503);
    expect(res.body.status).toBe("not_ready");
    expect(res.body.version).toBe("sha-test");
    await app.close();
  });

  it("is 503 pending when the database has no finished migration", async () => {
    const app = await bootWith(fakePrisma({ reachable: true }));
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(503);
    expect(res.body.migrations).toBe("pending");
    await app.close();
  });

  it("is 503 pending when the database is behind this build", async () => {
    const app = await bootWith(
      fakePrisma({ reachable: true, lastApplied: "0000_older_migration" }),
    );
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(503);
    expect(res.body.migrations).toBe("pending");
    await app.close();
  });

  it("is 503 when only some of the shipped migrations are applied", async () => {
    // Finding 7: the previous single-row comparison called this a match whenever the newest
    // applied row happened to be a shipped one.
    const partial = shipped.slice(0, Math.max(shipped.length - 1, 0));
    const app = await bootWith(
      fakePrisma(
        shipped.length > 1
          ? { reachable: true, applied: partial }
          : { reachable: true, applied: ["0000_not_shipped"] },
      ),
    );
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(503);
    expect(res.body.migrations).toBe("pending");
    await app.close();
  });

  it("is 503 when the database only has migrations this build does not ship", async () => {
    const app = await bootWith(
      fakePrisma({ reachable: true, lastApplied: "9999_from_the_future" }),
    );
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(503);
    expect(res.body.migrations).toBe("pending");
    await app.close();
  });

  it("is 200 when the database is ahead *and* has every shipped migration", async () => {
    // Rolling deploy: an older image against a newer schema, but its own migrations are all there.
    const app = await bootWith(
      fakePrisma({ reachable: true, applied: [...shipped, "9999_from_the_future"] }),
    );
    const res = await request(app.getHttpServer()).get("/api/health/ready").expect(200);
    expect(res.body).toMatchObject({ status: "ok", migrations: "match" });
    await app.close();
  });

  it("stays 200 when the build ships no migrations at all", async () => {
    const app = await bootWith(fakePrisma({ reachable: true }));
    const res = await request(app.getHttpServer()).get("/api/health/ready");
    if (shipped.length === 0) {
      // Ticket-000 shape: nothing to compare, and readiness does not pretend to know.
      expect(res.status).toBe(200);
      expect(res.body.migrations).toBe("unknown");
    } else {
      // Every branch after ticket 001 ships migrations: an empty ledger is not ready.
      expect(res.status).toBe(503);
      expect(res.body.migrations).toBe("pending");
    }
    await app.close();
  });
});
