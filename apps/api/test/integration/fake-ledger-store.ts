import {
  entryHash,
  GENESIS,
  LedgerAmbiguousError,
  LedgerUnavailableError,
  type DeletionLedgerStore,
  type LedgerEntry,
  type Resolution,
  type StoredEntry,
} from "../../src/privacy/ledger";

/**
 * A local stand-in for the owner's off-host append-only store (tests only), with the contract's
 * semantics: a conditional append (expected seq and hash must equal the last entry), epochs and
 * the fence, and definitive resolution (resolving an id it has not committed rejects it forever).
 * Its state outlives app instances, so a "restart" (a new app on the same store) is testable.
 * Fault switches: drop the answer of a committed or of a rejected append, refuse reads, and hold
 * an append until released.
 */
export class FakeLedgerStore implements DeletionLedgerStore {
  entries: StoredEntry[] = [];
  currentEpoch = 0;
  committed = new Set<string>();
  rejected = new Set<string>();
  faults: {
    dropCommitAnswer?: boolean;
    dropRejectAnswer?: boolean;
    rejectNext?: boolean;
    unreadable?: boolean;
  } = {};
  appendCalls = 0;
  private holds: (() => Promise<void>)[] = [];

  /** The next append waits for the returned release() (and resolves `reached` when it is waiting). */
  holdNextAppend(): { reached: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    let reachedResolve: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (reachedResolve = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    this.holds.push(async () => {
      reachedResolve();
      await gate;
    });
    return { reached, release };
  }

  private readable(): void {
    if (this.faults.unreadable) throw new LedgerUnavailableError();
  }

  async open(): Promise<number> {
    this.readable();
    return ++this.currentEpoch;
  }

  async last(): Promise<StoredEntry | null> {
    this.readable();
    return this.entries.at(-1) ?? null;
  }

  async append(
    entry: LedgerEntry,
    meta: { operationId: string; epoch: number; expectedSeq: number; expectedHash: string },
  ): Promise<Resolution> {
    this.appendCalls++;
    const hold = this.holds.shift();
    if (hold) await hold();
    this.readable();
    const tail = this.entries.at(-1);
    const ok =
      !this.faults.rejectNext &&
      !this.rejected.has(meta.operationId) &&
      meta.epoch === this.currentEpoch &&
      meta.expectedSeq === (tail?.seq ?? 0) &&
      meta.expectedHash === (tail?.entryHash ?? GENESIS) &&
      entry.seq === meta.expectedSeq + 1 &&
      entry.prevHash === meta.expectedHash;
    this.faults.rejectNext = false;
    if (ok) {
      this.entries.push({ ...entry, entryHash: entryHash(entry), operationId: meta.operationId });
      this.committed.add(meta.operationId);
      if (this.faults.dropCommitAnswer) throw new LedgerAmbiguousError();
      return "committed";
    }
    this.rejected.add(meta.operationId);
    if (this.faults.dropRejectAnswer) throw new LedgerAmbiguousError();
    return "rejected";
  }

  async resolve(operationId: string): Promise<Resolution> {
    this.readable();
    if (this.committed.has(operationId)) return "committed";
    this.rejected.add(operationId);
    return "rejected";
  }

  async readAll(): Promise<StoredEntry[]> {
    this.readable();
    return [...this.entries];
  }

  async fence(): Promise<number> {
    this.readable();
    return ++this.currentEpoch;
  }
}
