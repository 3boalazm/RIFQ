import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { bootApp, sql } from "./harness";
import { PrismaService } from "../../src/db/prisma.service";

/**
 * Regression (PR #25): the pg adapter sends a JavaScript Date without an offset, so Postgres reads it
 * in the session time zone. On a database whose default TimeZone was Asia/Riyadh, code expiry and the
 * resend cooldown shifted by three hours. The API pins every session to UTC; this test makes the
 * database default non-UTC for the duration and checks both the setting and a Date round trip.
 */
let app: INestApplication;

const setDatabaseDefault = (clause: string) =>
  sql(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I ${clause}', current_database()); END $$`);

beforeAll(async () => {
  // A database-level default applies to every new connection, including the API's pool.
  await setDatabaseDefault("SET TimeZone = ''Asia/Riyadh''");
  const probe = await sql("SELECT current_setting('TimeZone') AS tz");
  expect(probe[0]?.tz).toBe("Asia/Riyadh");
  app = await bootApp();
});

afterAll(async () => {
  await app?.close();
  await setDatabaseDefault("RESET TimeZone");
});

describe("API database sessions", () => {
  it("run with TimeZone=UTC whatever the server default", async () => {
    const prisma = app.get(PrismaService);
    const rows = await prisma.$queryRawUnsafe<{ tz: string }[]>(
      "SELECT current_setting('TimeZone') AS tz",
    );
    expect(rows[0]?.tz).toBe("UTC");
  });

  it("store a JavaScript Date as the same instant", async () => {
    const prisma = app.get(PrismaService);
    const at = new Date();
    const rows = await prisma.$queryRawUnsafe<{ drift: number }[]>(
      "SELECT abs(extract(epoch FROM ($1::timestamptz - now())))::float AS drift",
      at,
    );
    expect(rows[0]?.drift).toBeLessThan(60);
  });
});
