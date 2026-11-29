import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  entryHash,
  GENESIS,
  LedgerUnavailableError,
  type DeletionLedgerStore,
  type LedgerEntry,
  type Resolution,
  type StoredEntry,
} from "./ledger";

interface State {
  epoch: number;
  entries: StoredEntry[];
  committed: string[];
  rejected: string[];
}

/**
 * A FILE-backed stand-in for the owner's off-host store, with the same semantics (conditional
 * append, epochs and the fence, definitive resolution). TESTS ONLY: it lives on the same host, so
 * it is no deletion ledger at all — `createLedgerStore` refuses it outside NODE_ENV=test. It
 * exists so the ops tests can run `restore.sh` and `apply-deletions` end to end. A missing or
 * unreadable file is "the store cannot be read".
 */
export class FileLedgerStore implements DeletionLedgerStore {
  constructor(private readonly path: string) {}

  private load(): State {
    if (!existsSync(this.path)) throw new LedgerUnavailableError();
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as State;
    } catch {
      throw new LedgerUnavailableError();
    }
  }

  private save(state: State): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  /** Creates an empty ledger file (tests). */
  static init(path: string): FileLedgerStore {
    const store = new FileLedgerStore(path);
    store.save({ epoch: 0, entries: [], committed: [], rejected: [] });
    return store;
  }

  async open(): Promise<number> {
    const state = this.load();
    state.epoch++;
    this.save(state);
    return state.epoch;
  }

  async last(): Promise<StoredEntry | null> {
    return this.load().entries.at(-1) ?? null;
  }

  async append(
    entry: LedgerEntry,
    meta: { operationId: string; epoch: number; expectedSeq: number; expectedHash: string },
  ): Promise<Resolution> {
    const state = this.load();
    const tail = state.entries.at(-1);
    const ok =
      !state.rejected.includes(meta.operationId) &&
      meta.epoch === state.epoch &&
      meta.expectedSeq === (tail?.seq ?? 0) &&
      meta.expectedHash === (tail?.entryHash ?? GENESIS) &&
      entry.seq === meta.expectedSeq + 1 &&
      entry.prevHash === meta.expectedHash;
    if (ok) {
      state.entries.push({ ...entry, entryHash: entryHash(entry), operationId: meta.operationId });
      state.committed.push(meta.operationId);
    } else {
      state.rejected.push(meta.operationId);
    }
    this.save(state);
    return ok ? "committed" : "rejected";
  }

  async resolve(operationId: string): Promise<Resolution> {
    const state = this.load();
    if (state.committed.includes(operationId)) return "committed";
    if (!state.rejected.includes(operationId)) {
      state.rejected.push(operationId);
      this.save(state);
    }
    return "rejected";
  }

  async readAll(): Promise<StoredEntry[]> {
    return this.load().entries;
  }

  async fence(): Promise<number> {
    return this.open();
  }
}
