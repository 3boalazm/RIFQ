import "reflect-metadata";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";
import { FieldCrypto } from "../common/field-crypto";
import { encryptLegacyFields, FieldKeyMismatchError } from "../common/field-backfill";

/**
 * `node dist/cli/encrypt-fields.js` — encrypts identity values still in clear (ARENA-012b). The API
 * does the same before it listens; this is for an operator who wants it done (and counted) first.
 * Prints counts only, never a value.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.databaseUrl, options: "-c TimeZone=UTC" }),
  });
  try {
    const counts = await encryptLegacyFields(prisma, new FieldCrypto(config.fieldEncryptionKey));
    console.log(
      `encrypted: ${counts.accounts} accounts, ${counts.invites} invites, ${counts.pendingRegistrations} pending registrations, ${counts.comments} comments, ${counts.approvals} approval notes (all zero when already done and the key matches)`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  // The key-mismatch message names no value; any other error is reported by its name only.
  const e = error as Error;
  console.error(
    `encrypt-fields failed: ${e instanceof FieldKeyMismatchError ? e.message : e.name}`,
  );
  process.exit(1);
});
