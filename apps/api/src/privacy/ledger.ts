import { createHash } from "node:crypto";

/**
 * The deletion ledger (contract 0.15.1-draft, privacy block, D50/D51). The AUTHORITATIVE ledger
 * is an append-only store OUTSIDE this server that the owner provides; `identity.deletion_ledger`
 * is only a cache and never decides anything. Entries carry no email, name or raw id: SHA-256 of
 * the (random) account and subject ids, the time, and the hash of the previous entry.
 */
export interface LedgerEntry {
  seq: number;
  accountHash: string; // hex sha256(accountId)
  subjectHash: string; // hex sha256(subjectId)
  deletedAt: string; // ISO instant
  prevHash: string; // hex sha256 of the previous entry; GENESIS for seq 1
}

export interface StoredEntry extends LedgerEntry {
  entryHash: string;
  operationId: string;
}

export type Resolution = "committed" | "rejected";

/** The answer of an append that did not arrive (timeout, connection lost): outcome unknown. */
export class LedgerAmbiguousError extends Error {
  constructor(message = "deletion ledger: outcome unknown") {
    super(message);
    this.name = "LedgerAmbiguousError";
  }
}

/** The store could not be read (start, reconciliation, restore). */
export class LedgerUnavailableError extends Error {
  constructor(message = "deletion ledger: store unavailable") {
    super(message);
    this.name = "LedgerUnavailableError";
  }
}

/**
 * The adapter for the owner's off-host store. Its location and credentials come from the owner
 * at deploy time; nothing about them is in git. Every method may throw LedgerUnavailableError.
 */
export interface DeletionLedgerStore {
  /** Issues this writer's epoch; the store accepts appends only from its CURRENT epoch. */
  open(): Promise<number>;
  /** The last committed entry, or null for an empty ledger. */
  last(): Promise<StoredEntry | null>;
  /**
   * The conditional append: accepted only when `expectedSeq`/`expectedHash` equal the store's
   * last entry (0 / GENESIS for an empty ledger) and `epoch` is current. "rejected" is definite.
   * Throws LedgerAmbiguousError when the answer is lost: the store's durable append, not its
   * answer, is the point of no return.
   */
  append(
    entry: LedgerEntry,
    meta: { operationId: string; epoch: number; expectedSeq: number; expectedHash: string },
  ): Promise<Resolution>;
  /** Resolves an operation id definitively: an id it has not committed is REJECTED forever. */
  resolve(operationId: string): Promise<Resolution>;
  /** The whole ledger, in seq order. */
  readAll(): Promise<StoredEntry[]>;
  /** Advances the epoch (the restore FENCE): no append of an older epoch can commit afterwards. */
  fence(): Promise<number>;
}

/** Nest token for the store. `null` = no store configured: deletion is NOT enabled (D51). */
export const DELETION_LEDGER_STORE = "MASAHA_DELETION_LEDGER_STORE";

export const GENESIS = "0".repeat(64);

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** The entry hash: sha256 over a fixed, ordered serialisation of the entry's five fields. */
export function entryHash(entry: LedgerEntry): string {
  return sha256Hex(
    [entry.seq, entry.accountHash, entry.subjectHash, entry.deletedAt, entry.prevHash].join("|"),
  );
}

/** Seq without gaps from 1, every prevHash matching, every entryHash correct. */
export function checkChain(entries: StoredEntry[]): { ok: true } | { ok: false; at: number } {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.seq !== i + 1 || e.prevHash !== prev || e.entryHash !== entryHash(e)) {
      return { ok: false, at: i + 1 };
    }
    prev = e.entryHash;
  }
  return { ok: true };
}
