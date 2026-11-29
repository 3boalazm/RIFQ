import { FileLedgerStore } from "./file-ledger-store";
import type { DeletionLedgerStore } from "./ledger";

/**
 * The deletion-ledger store of this process. No production adapter ships: the owner provides the
 * off-host store at deploy time (D51), so outside tests this is always `null` — deletion NOT
 * enabled. `MASAHA_TEST_LEDGER_FILE` selects the on-host FileLedgerStore, and is refused (the
 * process does not start) anywhere but NODE_ENV=test: an on-host file is no deletion ledger.
 */
export function createLedgerStore(
  env: NodeJS.ProcessEnv = process.env,
): DeletionLedgerStore | null {
  const file = env.MASAHA_TEST_LEDGER_FILE?.trim();
  if (!file) return null;
  if ((env.NODE_ENV ?? "development") !== "test") {
    throw new Error("MASAHA_TEST_LEDGER_FILE is for tests only (NODE_ENV=test): refusing to start");
  }
  return new FileLedgerStore(file);
}
