import { Global, Module } from "@nestjs/common";
import { DELETION_LEDGER_STORE } from "./ledger";
import { createLedgerStore } from "./ledger-store-factory";
import { DeletionReconciler } from "./reconciler";

/**
 * The deletion ledger and the readiness state, one per process. No store adapter ships: the
 * owner provides the off-host store at deploy time, and until then the store is `null` and
 * deletion is NOT enabled (D51). Tests override DELETION_LEDGER_STORE with a local fake store, or
 * select the on-host FileLedgerStore with MASAHA_TEST_LEDGER_FILE (NODE_ENV=test only).
 */
@Global()
@Module({
  providers: [
    { provide: DELETION_LEDGER_STORE, useFactory: () => createLedgerStore() },
    DeletionReconciler,
  ],
  exports: [DeletionReconciler],
})
export class DeletionLedgerModule {}
