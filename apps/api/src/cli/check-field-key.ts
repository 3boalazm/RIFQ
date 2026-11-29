/**
 * The restore's key check (ARENA-012b; `scripts/ops/restore.sh`), run on the isolated stage BEFORE
 * the deletion gate fences the store and before any cutover:
 *
 *   node dist/cli/check-field-key.js
 *
 * Against MASAHA_RESTORE_DATABASE_URL (a <db>_restore_stage / <db>_restore_check database, never
 * the live one). Exit 0 when the backup's encryption state was made with the configured
 * FIELD_ENCRYPTION_KEY, or when the backup has no state row yet (taken before the API's first
 * start: it encrypts on start, with this key). Exit 3 when the key differs or the state is
 * unreadable: promoting it would leave an API that refuses to start. Prints no value.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";
import { FieldCrypto } from "../common/field-crypto";
import { KEY_CHECK_TEXT } from "../common/field-backfill";
import { restoreTarget } from "./apply-deletions";

export type KeyCheck = "match" | "not-yet-encrypted" | "mismatch";

export function judgeKeyCheck(rows: { key_check: string }[], crypto: FieldCrypto): KeyCheck {
  if (rows.length === 0) return "not-yet-encrypted";
  try {
    return crypto.decrypt(rows[0]!.key_check) === KEY_CHECK_TEXT ? "match" : "mismatch";
  } catch {
    return "mismatch";
  }
}

async function main(): Promise<number> {
  const config = loadConfig();
  let url: string;
  try {
    url = restoreTarget(process.env, config.databaseUrl);
  } catch (error) {
    console.error(`check-field-key: REFUSED (${(error as Error).message})`);
    return 3;
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }),
  });
  try {
    const rows = await prisma.$queryRaw<{ key_check: string }[]>`
      SELECT key_check FROM identity.field_encryption WHERE singleton`;
    const verdict = judgeKeyCheck(rows, new FieldCrypto(config.fieldEncryptionKey));
    if (verdict === "mismatch") {
      console.error(
        "check-field-key: REFUSED (the backup was encrypted with a different FIELD_ENCRYPTION_KEY)",
      );
      return 3;
    }
    console.error(`check-field-key: ok (${verdict})`);
    return 0;
  } catch (error) {
    console.error(
      `check-field-key: REFUSED (cannot read the encryption state: ${(error as Error).name})`,
    );
    return 3;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main().then((code) => process.exit(code));
}
