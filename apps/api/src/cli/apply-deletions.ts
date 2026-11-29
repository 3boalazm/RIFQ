/**
 * The restore gate's apply step (contract 0.15.1-draft, D50/D51; `scripts/ops/restore.sh`):
 *
 *   node dist/cli/apply-deletions.js [--fence] --live-deletions <count|absent>
 *     [--owner-attests-deletion-never-enabled]   (only meaningful without a store)
 *
 * Runs against MASAHA_RESTORE_DATABASE_URL — REQUIRED, and refused unless it names a
 * <db>_restore_stage / <db>_restore_check database other than the live one — with the API
 * stopped. `--fence` (a real restore) advances the off-host store's epoch first. Reads the whole
 * ledger, checks its chain, applies every entry with the API's deletion code, verifies nothing of
 * a listed account remains. Exit 0 when the gate passes, 3 when it REFUSES (store unreadable,
 * chain broken, rows remain, or deletions recorded without a store) — the restore then needs the
 * owner's explicit, recorded decision. Prints counts and reasons only: no ids, no email.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";
import { createLedgerStore } from "../privacy/ledger-store-factory";
import { runRestoreGate } from "../privacy/restore-gate";

/** The database name of a PostgreSQL URL (path segment), or null. */
export function databaseName(url: string): string | null {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
    return name || null;
  } catch {
    return null;
  }
}

/**
 * The target must be named explicitly and be an isolated restore copy — never the live database
 * (the application URL's database) — before anything contacts the ledger.
 */
export function restoreTarget(env: NodeJS.ProcessEnv, liveUrl: string): string {
  const url = env.MASAHA_RESTORE_DATABASE_URL?.trim();
  if (!url) throw new Error("MASAHA_RESTORE_DATABASE_URL is required (the isolated restored copy)");
  const target = databaseName(url);
  if (!target || !/_restore_(stage|check)$/.test(target)) {
    throw new Error(
      "the restore target must be a <db>_restore_stage or <db>_restore_check database",
    );
  }
  if (target === databaseName(liveUrl)) throw new Error("the restore target is the live database");
  return url;
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const config = loadConfig();
  const fence = process.argv.includes("--fence");
  let url: string;
  try {
    url = restoreTarget(process.env, config.databaseUrl);
  } catch (error) {
    console.error(`apply-deletions: REFUSED (${(error as Error).message})`);
    return 3;
  }
  const live = argValue("--live-deletions");
  const liveDeletions = live === undefined || live === "absent" ? "absent" : Number(live);
  if (liveDeletions !== "absent" && !Number.isInteger(liveDeletions)) {
    console.error("apply-deletions: REFUSED (--live-deletions must be a count or 'absent')");
    return 3;
  }
  const prisma = new PrismaClient({
    // The isolated restored copy only (checked above).
    adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }),
  });
  try {
    const result = await runRestoreGate(prisma, createLedgerStore(), {
      fence,
      liveDeletions,
      deletionConfigured:
        process.argv.includes("--deletion-configured") ||
        Boolean(process.env.MASAHA_DELETION_JOURNAL?.trim()),
      ownerAttestsNeverEnabled: process.argv.includes("--owner-attests-deletion-never-enabled"),
    });
    const summary = `entries=${result.entries} applied=${result.applied}${fence ? " fenced" : ""}`;
    if (!result.ok) {
      console.error(`apply-deletions: REFUSED (${result.reason}) ${summary}`);
      return 3;
    }
    console.log(`apply-deletions: ok ${summary}${result.reason ? ` (${result.reason})` : ""}`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`apply-deletions: failed (${(error as Error).name})`);
      process.exit(3);
    },
  );
}
