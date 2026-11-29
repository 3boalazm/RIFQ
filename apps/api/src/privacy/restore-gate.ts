import type { PrismaClient } from "@prisma/client";
import { applyDeletion } from "./apply-deletion";
import { checkChain, type DeletionLedgerStore, type StoredEntry } from "./ledger";

export interface RestoreGateResult {
  ok: boolean;
  /** Why the gate refused (no ids, no email). */
  reason?: string;
  entries: number;
  applied: number;
  epoch?: number;
}

/**
 * The RESTORE GATE (contract 0.15.1-draft, D50/D51), run against an ISOLATED restored database
 * with the API stopped. With `fence` (a real restore) it first advances the store's epoch: no
 * append of the stopped writer can commit afterwards, even one still in transit whose journal
 * was lost, so every operation the store has not committed is rejected for good. It then reads
 * the WHOLE off-host ledger, checks its chain, applies EVERY entry with the one deletion code (an
 * account restored from an older backup is deleted again, with its anonymous audit row), and
 * verifies that no listed account and no row of a listed subject remains in any table with a
 * `subject_id` column. It REFUSES when the store cannot be read or the chain is broken — the
 * restore then needs the owner's explicit, recorded decision.
 *
 * With NO store configured (deletion not enabled in this deployment, D51) there can be no
 * deletion to re-apply — unless the restored database's cache says deletions happened, which
 * means a store existed: then it refuses too.
 */
export interface RestoreGateOptions {
  fence: boolean;
  /**
   * Used only when no store is configured: the number of entries in the LIVE database's ledger
   * cache, or "absent" when the live database is gone.
   */
  liveDeletions: number | "absent";
  /** The deployment is configured for deletion (a journal is set): a store is then required. */
  deletionConfigured: boolean;
  /**
   * The owner's explicit, recorded attestation that deletion was never enabled in this
   * deployment (restore.sh --deletion-never-enabled). Without a store, nothing on this host can
   * prove that: an off-host append can commit before the local cache row, and both caches and
   * the configuration can be lost.
   */
  ownerAttestsNeverEnabled: boolean;
}

export async function runRestoreGate(
  db: PrismaClient,
  store: DeletionLedgerStore | null,
  options: RestoreGateOptions,
): Promise<RestoreGateResult> {
  if (!store) {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM identity.deletion_ledger`;
    const copy = row?.n ?? 0;
    const refuse = (reason: string): RestoreGateResult => ({
      ok: false,
      entries: copy,
      applied: 0,
      reason,
    });
    // Evidence that deletion DID run always refuses, attestation or not.
    if (copy > 0) {
      return refuse(
        "the restored database records deletions but no off-host ledger store is configured",
      );
    }
    if (options.deletionConfigured) {
      return refuse(
        "this deployment is configured for deletion but no off-host ledger store is configured",
      );
    }
    if (options.liveDeletions !== "absent" && options.liveDeletions > 0) {
      return refuse(
        "the live database records deletions but no off-host ledger store is configured",
      );
    }
    // Empty caches prove nothing (a backup from before the first deletion has one, and an
    // off-host commit can precede the local cache row): only the owner's recorded decision.
    if (!options.ownerAttestsNeverEnabled) {
      return refuse(
        "no off-host ledger store is configured: nothing here proves deletion never ran (the owner's recorded --deletion-never-enabled is required)",
      );
    }
    return {
      ok: true,
      entries: 0,
      applied: 0,
      reason: "no store; the owner attests deletion was never enabled",
    };
  }

  let epoch: number | undefined;
  let entries: StoredEntry[];
  try {
    if (options.fence) epoch = await store.fence();
    entries = await store.readAll();
  } catch {
    return {
      ok: false,
      entries: 0,
      applied: 0,
      reason: "the off-host deletion ledger cannot be read",
    };
  }
  const chain = checkChain(entries);
  if (!chain.ok) {
    return {
      ok: false,
      entries: entries.length,
      applied: 0,
      reason: `the ledger chain is broken at seq ${chain.at}`,
    };
  }

  let applied = 0;
  for (const entry of entries) {
    applied += await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; subject_id: string }[]>`
        SELECT id::text AS id, subject_id::text AS subject_id FROM identity.account
        WHERE encode(sha256(convert_to(id::text, 'UTF8')), 'hex') = ${entry.accountHash}
        FOR UPDATE`;
      const account = rows[0];
      if (account) {
        await applyDeletion(tx, account.id, account.subject_id);
        await tx.auditLog.create({ data: { action: "account.deleted" } });
      }
      // Rows of the subject without an account row (a partial restore) go too.
      await deleteSubjectRowsByHash(tx as unknown as PrismaClient, entry.subjectHash);
      await tx.$executeRaw`
        INSERT INTO identity.deletion_ledger
          (seq, account_hash, subject_hash, deleted_at, prev_hash, entry_hash, operation_id)
        VALUES (${entry.seq}, decode(${entry.accountHash}, 'hex'), decode(${entry.subjectHash}, 'hex'),
                ${new Date(entry.deletedAt)}, decode(${entry.prevHash}, 'hex'),
                decode(${entry.entryHash}, 'hex'), ${entry.operationId}::uuid)
        ON CONFLICT (seq) DO UPDATE SET
          account_hash = EXCLUDED.account_hash, subject_hash = EXCLUDED.subject_hash,
          deleted_at = EXCLUDED.deleted_at, prev_hash = EXCLUDED.prev_hash,
          entry_hash = EXCLUDED.entry_hash, operation_id = EXCLUDED.operation_id`;
      return account ? 1 : 0;
    });
  }

  const remaining = await remainingRows(db, entries);
  if (remaining > 0) {
    return {
      ok: false,
      entries: entries.length,
      applied,
      epoch,
      reason: `${remaining} row(s) of listed accounts remain`,
    };
  }
  return { ok: true, entries: entries.length, applied, epoch };
}

/** Every table with a `subject_id` column, from the catalog (a table added later is covered). */
async function subjectTables(db: PrismaClient): Promise<string[]> {
  const rows = await db.$queryRaw<{ t: string }[]>`
    SELECT quote_ident(table_schema) || '.' || quote_ident(table_name) AS t
    FROM information_schema.columns
    WHERE column_name = 'subject_id' AND table_schema IN ('identity', 'clinical')
    ORDER BY 1`;
  return rows.map((row) => row.t);
}

async function deleteSubjectRowsByHash(db: PrismaClient, subjectHash: string): Promise<void> {
  for (const table of await subjectTables(db)) {
    if (table === "identity.account") continue; // accounts go through applyDeletion only
    await db.$executeRawUnsafe(
      `DELETE FROM ${table} WHERE encode(sha256(convert_to(subject_id::text, 'UTF8')), 'hex') = $1`,
      subjectHash,
    );
  }
}

async function remainingRows(db: PrismaClient, entries: StoredEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  const accountHashes = entries.map((e) => e.accountHash);
  const subjectHashes = entries.map((e) => e.subjectHash);
  let total = 0;
  const [accounts] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM identity.account
    WHERE encode(sha256(convert_to(id::text, 'UTF8')), 'hex') = ANY(${accountHashes})`;
  total += accounts?.n ?? 0;
  for (const table of await subjectTables(db)) {
    const rows = await db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${table} WHERE encode(sha256(convert_to(subject_id::text, 'UTF8')), 'hex') = ANY($1)`,
      subjectHashes,
    );
    total += rows[0]?.n ?? 0;
  }
  return total;
}
