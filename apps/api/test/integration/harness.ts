import "reflect-metadata";
import { FieldCrypto } from "../../src/common/field-crypto";
import { KEY_CHECK_TEXT } from "../../src/common/field-backfill";
import { DEV_FIELD_ENCRYPTION_KEY } from "../../src/config";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import cookieParser from "cookie-parser";
import { ValidationPipe } from "@nestjs/common";
import request from "supertest";

/**
 * Integration harness: a real PostgreSQL (CI service container), migrations applied from
 * apps/api/prisma/migrations, a clean schema per run. No mocks of the database.
 */
export const TEST_DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://masaha_dev:dev-only-not-secret@127.0.0.1:55432/masaha_dev?schema=public";

export async function sql(
  query: string,
  params: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(query, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

export async function resetDatabase(): Promise<void> {
  await sql(`DROP SCHEMA IF EXISTS clinical CASCADE; DROP SCHEMA IF EXISTS identity CASCADE;`);
  const dir = path.resolve(__dirname, "../../prisma/migrations");
  const migrations = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const migration of migrations) {
    const file = path.join(dir, migration, "migration.sql");
    const statements = readFileSync(file, "utf8");
    await sql(statements);
  }
  // The test API runs as after its one-time field encryption (ARENA-012b): the state row with the
  // development key's check, so every row the tests write is written encrypted, as the API does.
  await sql(
    `INSERT INTO identity.field_encryption (singleton, key_check, encrypted_at) VALUES (true, $1, now())`,
    [testCrypto.encrypt(KEY_CHECK_TEXT)],
  );
}

export interface TestApp {
  app: INestApplication;
  agent: ReturnType<typeof request.agent>;
}

/**
 * Boots the Nest app exactly as production does (global prefix, cookie parser, problem filter).
 * `databaseUrl` overrides the connection string (readiness tests point it at a closed port).
 *
 * `options.env` is applied **before** the module is compiled, because `loadConfig()` reads it when
 * the CONFIG provider is instantiated: this is how a test asks for a `REVIEW_BUILD=false`
 * (participants) server or a `REVIEW_BUILD=true` (review) one in the same suite.
 */
export async function bootApp(
  databaseUrl: string = TEST_DATABASE_URL,
  options: {
    env?: Record<string, string | undefined>;
    /**
     * Provider overrides applied before the module is compiled. Used by ARENA-010's DST tests,
     * which stand the server's clock (`CLOCK`) on Europe/London's change days: a change day is not
     * within the last 28 days of most calendar days, so waiting for the calendar is no option.
     */
    overrides?: { token: unknown; value: unknown }[];
  } = {},
): Promise<INestApplication> {
  // Configure before the module loads config.
  process.env.DATABASE_URL = databaseUrl;
  process.env.SESSION_SECRET ??= "test-only-session-secret-not-production";
  process.env.NODE_ENV = "test";
  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  const { AppModule } = await import("../../src/app.module");
  const { AuthMiddleware } = await import("../../src/auth/auth.middleware");
  const { ProblemFilter } = await import("../../src/common/problem");

  const builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of options.overrides ?? []) {
    builder.overrideProvider(override.token as never).useValue(override.value);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  // As main.ts: the security headers before anything else.
  const { securityHeaders } = await import("../../src/common/security-headers");
  app.use(securityHeaders());
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new ProblemFilter());
  // As main.ts: the shared report reads are served before the JSON parser and the session middleware.
  // As main.ts: the readiness gate (contract 0.15.1-draft) first, ahead of everything else.
  const { readinessGate } = await import("../../src/privacy/readiness");
  const { DeletionReconciler } = await import("../../src/privacy/reconciler");
  app.use(readinessGate(() => app.get(DeletionReconciler)));
  const { sharedReportHandler } = await import("../../src/report/shared-report");
  const { ReportService } = await import("../../src/report/report.service");
  app.use(sharedReportHandler(() => app.get(ReportService)));
  const middleware = app.get(AuthMiddleware);
  app.use((req: unknown, res: unknown, next: () => void) =>
    middleware.use(req as never, res as never, next),
  );
  await app.init();
  return app;
}

export interface ApiClient {
  get: (url: string) => Promise<TestResponse>;
  post: (url: string, body: unknown, match?: string) => Promise<TestResponse>;
  put: (url: string, body: unknown, match?: string) => Promise<TestResponse>;
  postNoCsrf: (url: string, body: unknown) => Promise<TestResponse>;
  postWithCsrf: (url: string, body: unknown, csrf: string) => Promise<TestResponse>;
  del: (url: string) => Promise<TestResponse>;
  /** Sends `raw` verbatim as an application/json body (malformed-JSON tests), with the CSRF header. */
  raw: (method: "post" | "put", url: string, raw: string) => Promise<TestResponse>;
}

export interface TestResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Record<string, unknown>;
}

/** A browser-like agent: keeps cookies, echoes the CSRF cookie in the header. */
export function client(app: INestApplication): ApiClient {
  const agent = request.agent(app.getHttpServer());
  const state: { csrf?: string } = {};
  const wrap = (method: "get" | "post" | "put" | "delete") => (url: string, match?: string) => {
    const req = agent[method](url);
    if (match) req.set("If-Match", match);
    return {
      send: async (body?: unknown): Promise<TestResponse> => {
        if (state.csrf) req.set("x-masaha-csrf", state.csrf);
        const res = body === undefined ? await req : await req.send(body as object);
        const cookies = (res.headers["set-cookie"] ?? []) as unknown as string[];
        for (const cookie of cookies) {
          const [pair] = cookie.split(";");
          const [name, value] = (pair ?? "").split("=");
          if (name === "masaha_csrf" && value) state.csrf = value;
        }
        return res as unknown as TestResponse;
      },
    };
  };
  return {
    get: (url: string) => wrap("get")(url).send(),
    post: (url, body, match) => wrap("post")(url, match).send(body),
    put: (url, body, match) => wrap("put")(url, match).send(body),
    postNoCsrf: (url: string, body: unknown) =>
      agent
        .post(url)
        .send(body as object)
        .then((res) => res as unknown as TestResponse),
    /** Sends an explicit CSRF header (a foreign token, for the session-binding test). */
    postWithCsrf: (url: string, body: unknown, csrf: string) =>
      agent
        .post(url)
        .set("x-masaha-csrf", csrf)
        .send(body as object)
        .then((res) => res as unknown as TestResponse),
    del: (url: string) => wrap("delete")(url).send(),
    raw: (method, url, raw) => {
      const req = agent[method](url).set("content-type", "application/json");
      if (state.csrf) req.set("x-masaha-csrf", state.csrf);
      return req.send(raw).then((res) => res as unknown as TestResponse);
    },
  };
}

/**
 * The harness applies `migration.sql` directly (no Prisma schema engine in this sandbox), so the
 * bookkeeping table production relies on has to be created here: readiness compares against the
 * finished rows of `_prisma_migrations`.
 */
export async function recordMigrations(names: string[]): Promise<void> {
  await sql(`
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      id VARCHAR(36) PRIMARY KEY,
      checksum VARCHAR(64) NOT NULL,
      finished_at TIMESTAMPTZ,
      migration_name VARCHAR(255) NOT NULL,
      logs TEXT,
      rolled_back_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      applied_steps_count INTEGER NOT NULL DEFAULT 0
    );`);
  await sql(`DELETE FROM "_prisma_migrations"`);
  for (const name of names) {
    await sql(
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
       VALUES (gen_random_uuid()::text, repeat('0', 64), now(), $1, 1)`,
      [name],
    );
  }
}

/**
 * The field encryption the test API uses (the development key, ARENA-012b): raw SQL that writes or
 * reads identity columns goes through it, exactly as the services do.
 */
export const testCrypto = new FieldCrypto(DEV_FIELD_ENCRYPTION_KEY);

export async function createInviteRow(role: string, email: string, token: string): Promise<void> {
  const { createHash } = await import("node:crypto");
  const normalized = email.trim().toLowerCase();
  await sql(
    `INSERT INTO identity.invite (id, token_hash, invited_email, invited_email_lookup, role, status, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4::identity."Role", 'pending', now() + interval '7 days')`,
    [
      createHash("sha256").update(token).digest("hex"),
      testCrypto.encrypt(normalized),
      testCrypto.emailLookup(normalized),
      role,
    ],
  );
}

export async function grantRole(
  accountId: string,
  role: string,
  permissions: string[],
): Promise<void> {
  for (const permission of permissions) {
    await sql(
      `INSERT INTO identity.role_grant (id, account_id, role, permission)
       VALUES (gen_random_uuid(), $1::uuid, $2::identity."Role", $3)`,
      [accountId, role, permission],
    );
  }
}

export const STRONG_PASSWORD = "correct-horse-battery-staple";

export interface ParticipantAccount {
  accountId: string;
  subjectId: string;
  email: string;
  password: string;
}

/**
 * Creates a participant account directly, the only way one exists in this build: `user` is never
 * invitable (contract Role / AGENTS role matrix), so there is no route that can create it.
 *
 * A permission-less role has no `role_grant` row — `grantRowsFor("user")` is empty — which is why
 * the account authenticates with zero permissions and owes no consents. That is the model's own
 * answer for `user`, and the review path is unreachable from this account by construction.
 */
export async function createParticipant(
  options: { email?: string; name?: string } = {},
): Promise<ParticipantAccount> {
  const { randomUUID } = await import("node:crypto");
  const { hashPassword } = await import("../../src/auth/crypto");
  const accountId = randomUUID();
  const subjectId = randomUUID();
  const email = options.email ?? `participant-${accountId}@example.invalid`;
  await sql(
    `INSERT INTO identity.account (id, email, email_lookup, name, password_hash, subject_id, created_at, updated_at, email_verified_at)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, now(), now(), now())`,
    [
      accountId,
      testCrypto.encrypt(email.toLowerCase()),
      testCrypto.emailLookup(email),
      testCrypto.encrypt(options.name ?? "participant"),
      await hashPassword(STRONG_PASSWORD),
      subjectId,
    ],
  );
  return { accountId, subjectId, email, password: STRONG_PASSWORD };
}

/** Signs a participant in through the real login route and returns the cookie-keeping client. */
export async function loginParticipant(
  app: INestApplication,
  participant: ParticipantAccount,
): Promise<ApiClient> {
  const api = client(app);
  const res = await api.post("/api/auth/login", {
    email: participant.email,
    password: participant.password,
  });
  if (res.status !== 200) throw new Error(`participant login failed: ${res.status}`);
  return api;
}
