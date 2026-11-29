import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { CONFIG, type AppConfig } from "../config";
import { lockAccount } from "../common/guest-lock";
import { PrismaService } from "../db/prisma.service";
import { applyDeletion } from "./apply-deletion";
import { OperationJournal } from "./journal";
import {
  checkChain,
  DELETION_LEDGER_STORE,
  type DeletionLedgerStore,
  type StoredEntry,
} from "./ledger";

/**
 * Reconciliation and the READINESS GATE (contract 0.15.1-draft). Not ready — every request but
 * /health/* answers 503 SERVICE_NOT_READY, /health/ready answers 503 — at every start until the
 * off-host ledger has been read, every locally journalled operation id resolved, and every
 * off-host entry whose account still exists applied with the one deletion code; and again after
 * any delete whose outcome is unknown or whose database commit failed after the store committed.
 * With no store configured (deletion not enabled, D51) there is nothing to reconcile, unless the
 * journal still holds an unresolved operation — then the API stays not ready.
 */
@Injectable()
export class DeletionReconciler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeletionReconciler.name);
  private readyState = false;
  private writerEpoch: number | null = null;
  private retry: NodeJS.Timeout | null = null;
  private running: Promise<boolean> | null = null;
  /** Bumped by every markReconciling: a pass that started before a newer failure never reopens. */
  private generation = 0;
  /** Operation ids sent (or about to be sent) to the store and not yet finished in this process. */
  private readonly inFlight = new Map<string, { settled: Promise<void>; settle: () => void }>();
  readonly journal: OperationJournal | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(DELETION_LEDGER_STORE) readonly store: DeletionLedgerStore | null,
  ) {
    this.journal = config.deletionJournal ? new OperationJournal(config.deletionJournal) : null;
  }

  get ready(): boolean {
    return this.readyState;
  }

  /** The epoch the store issued to this writer at start (null until then). */
  get epoch(): number | null {
    return this.writerEpoch;
  }

  /** Deletion is enabled only with a store AND a journal (D51). */
  get enabled(): boolean {
    return this.store !== null && this.journal !== null;
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.reconcile();
  }

  onModuleDestroy(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** Enters the not-ready state at once and reconciles in the background until it succeeds. */
  markReconciling(): void {
    this.readyState = false;
    this.generation++;
    this.schedule();
  }

  /**
   * May a delete holding the ledger lock send an append now? It first waits until every earlier
   * operation of this process has reported its outcome (an earlier holder's commit releases the
   * lock just before its bookkeeping finishes; a failing one marks not-ready before it settles),
   * then answers with the readiness. Call ONLY under the ledger lock.
   */
  async mayAppend(): Promise<boolean> {
    await Promise.all([...this.inFlight.values()].map((entry) => entry.settled));
    return this.readyState;
  }

  begin(operationId: string): void {
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => (settle = resolve));
    this.inFlight.set(operationId, { settled, settle });
  }

  /** The operation has reported: final and journalled, or reconciliation has been entered. */
  settle(operationId: string): void {
    this.inFlight.get(operationId)?.settle();
    this.inFlight.delete(operationId);
  }

  /** One reconciliation pass; concurrent callers share it. Resolves to the resulting readiness. */
  reconcile(): Promise<boolean> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pass(): Promise<boolean> {
    const generation = this.generation;
    try {
      if (!this.store || !this.journal) {
        // Not enabled: ready unless a journal on this volume still holds an unresolved operation.
        this.readyState = !this.journal || this.journal.pending().length === 0;
        if (!this.readyState) this.schedule();
        return this.readyState;
      }
      this.writerEpoch ??= await this.store.open();
      for (const operationId of this.journal.pending()) {
        this.journal.done(operationId, await this.store.resolve(operationId));
        this.settle(operationId);
      }
      const entries = await this.store.readAll();
      const chain = checkChain(entries);
      if (!chain.ok) throw new Error(`deletion ledger chain broken at seq ${chain.at}`);
      for (const entry of entries) await this.applyEntry(entry);
      // Never reopen over a newer failure, or while an operation of this process is unresolved.
      if (generation !== this.generation || this.inFlight.size > 0) {
        this.schedule();
        return false;
      }
      this.readyState = true;
      if (this.retry) clearTimeout(this.retry);
      this.retry = null;
      return true;
    } catch (error) {
      this.readyState = false;
      // Never the entry contents: the error class and message only (no ids, no email).
      this.logger.warn(`deletion ledger reconciliation failed: ${(error as Error).name}`);
      this.schedule();
      return false;
    }
  }

  /** Applies one off-host entry when its account still exists, and caches it. Idempotent. */
  private async applyEntry(entry: StoredEntry): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; subject_id: string }[]>`
        SELECT id::text AS id, subject_id::text AS subject_id FROM identity.account
        WHERE encode(sha256(convert_to(id::text, 'UTF8')), 'hex') = ${entry.accountHash}`;
      const account = rows[0];
      if (account) {
        await lockAccount(tx, account.id, true);
        await applyDeletion(tx, account.id, account.subject_id);
        // The same single anonymous audit row as the API's delete (action and time only).
        await this.audit.record("account.deleted", { tx });
      }
      await tx.$executeRaw`
        INSERT INTO identity.deletion_ledger
          (seq, account_hash, subject_hash, deleted_at, prev_hash, entry_hash, operation_id)
        VALUES (${entry.seq}, decode(${entry.accountHash}, 'hex'), decode(${entry.subjectHash}, 'hex'),
                ${new Date(entry.deletedAt)}, decode(${entry.prevHash}, 'hex'),
                decode(${entry.entryHash}, 'hex'), ${entry.operationId}::uuid)
        ON CONFLICT (seq) DO NOTHING`;
    });
  }

  private schedule(): void {
    if (this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.reconcile();
    }, this.config.deletionReconcileRetryMs);
    this.retry.unref();
  }
}
