/**
 * D39 — deletes UNREGISTERED guest data 30 days after the guest session started.
 *
 * Run on the server on a schedule (the schedule itself is an ops concern, wired by the lead with
 * scripts/ops/; this repository deliberately ships no in-process timer):
 *
 *   pnpm --filter api guest:purge
 *
 * What it deletes, for guest accounts (`email IS NULL`) whose earliest session started
 * `GUEST_RETENTION_DAYS` ago or earlier, and which hold no live session right now:
 *
 *   - their clinical residue: case profiles, plan items, answers and review comments (cascade),
 *     and the attempts themselves;
 *   - their pathway row (clinical.subject_pathway);
 *   - the guest account itself — sessions, consents, role grants and pending registrations
 *     cascade, and the audit trail keeps pseudonymous rows with the account reference nulled.
 *
 * What it never touches:
 *   - accounts with an email (registered, or claimed at login — their attempts, even ones started
 *     as a guest before the claim, belong to the registered subject);
 *   - guests with a live session (revoked_at IS NULL, expires_at and idle_expires_at in the future);
 *   - the issuance/wrong-entry ledger (identity.registration_event) inside its 24 h windows: it
 *     outlives accounts by design, so a purged guest does not earn back their budget. Ledger rows
 *     older than LEDGER_KEEP_HOURS (outside every window, so they count for nothing) ARE deleted:
 *     they hold address HMACs and there is no reason to keep them (D39, data minimisation).
 *
 * Idempotent: a re-run finds nothing to delete. Overlap-safe: a transaction-scoped advisory lock
 * makes a second concurrent run a no-op. Deletions and the single audit row commit together.
 *
 * Race-safe against verification and claim: every candidate is locked with the same `FOR UPDATE`
 * account-row lock the API's guest lock takes (GuestLockService), and only after the lock is held
 * are the deletion predicates re-checked — email still NULL (a verification or claim that committed
 * while we waited wins the account), no live session, still aged. A verification that is in flight
 * when this job runs therefore commits onto an account that is never deleted around it, and its
 * attempts survive.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";

export const GUEST_RETENTION_DAYS = 30;
/** Ledger rows older than this are outside every 24 h budget window (twice the window, for skew). */
export const LEDGER_KEEP_HOURS = 48;
/** App-wide constant for the purge's advisory lock (arbitrary, unique across the codebase). */
const GUEST_PURGE_LOCK_KEY = 880_006;

export interface GuestPurgeResult {
  /** false when another purge held the advisory lock; nothing was deleted. */
  ran: boolean;
  deletedAccounts: number;
  deletedAttempts: number;
  deletedPathways: number;
  /** registration_event rows past LEDGER_KEEP_HOURS. */
  deletedLedgerRows: number;
  cutoff: Date;
}

interface GuestRow {
  id: string;
  subject_id: string;
}

export async function purgeStaleGuests(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<GuestPurgeResult> {
  const cutoff = new Date(now.getTime() - GUEST_RETENTION_DAYS * 86_400_000);
  return prisma.$transaction(async (tx) => {
    const lockRows = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(${GUEST_PURGE_LOCK_KEY}) AS locked`;
    if (!lockRows[0]?.locked) {
      return {
        ran: false,
        deletedAccounts: 0,
        deletedAttempts: 0,
        deletedPathways: 0,
        deletedLedgerRows: 0,
        cutoff,
      };
    }

    const deletedLedgerRows = await tx.registrationEvent
      .deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - LEDGER_KEEP_HOURS * 3_600_000) } },
      })
      .then(({ count }) => count);

    // Candidates: guests by email, aged by their earliest session (falling back to the account's
    // creation), never a live session. This selection is only a hint — every candidate is locked
    // and its predicates re-checked before anything is deleted, so a verification or claim that
    // races this run wins cleanly (see the header comment).
    const candidates = await tx.$queryRaw<GuestRow[]>`
      SELECT a.id, a.subject_id
      FROM identity.account a
      WHERE a.email IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM identity.session s
          WHERE s.account_id = a.id
            AND s.revoked_at IS NULL
            AND s.expires_at > ${now}
            AND s.idle_expires_at > ${now}
        )
        AND COALESCE(
          (SELECT MIN(s2.created_at) FROM identity.session s2 WHERE s2.account_id = a.id),
          a.created_at
        ) <= ${cutoff}
      ORDER BY a.id`;

    if (candidates.length === 0) {
      return {
        ran: true,
        deletedAccounts: 0,
        deletedAttempts: 0,
        deletedPathways: 0,
        deletedLedgerRows,
        cutoff,
      };
    }

    let deletedAttempts = 0;
    let deletedPathways = 0;
    let deletedAccounts = 0;
    // Chunked so a large backlog does not build one giant statement; each chunk is one transaction
    // overall with the lock, so concurrent API traffic interleaves between chunks safely.
    const CHUNK = 200;
    for (let offset = 0; offset < candidates.length; offset += CHUNK) {
      const chunk = candidates.slice(offset, offset + CHUNK);
      // Candidates are ordered by account id, so anyone else taking more than one account lock
      // takes them in the same order — no deadlock cycle.
      for (const candidate of chunk) {
        // The SAME lock the API's guest lock takes, per candidate: a verification or claim that is
        // in flight holds this row. We wait for it — what it commits decides what we delete.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM identity.account WHERE id = ${candidate.id}::uuid FOR UPDATE`;
        if (locked.length === 0) continue; // deleted by whoever held the lock before us
        // Re-check every deletion predicate under the lock — none of these held while we waited.
        const [recheck] = await tx.$queryRaw<
          {
            email: string | null;
            created_at: Date;
            earliest: Date | null;
            live: boolean;
          }[]
        >`
          SELECT a.email, a.created_at,
                 (SELECT MIN(s.created_at) FROM identity.session s WHERE s.account_id = a.id) AS earliest,
                 EXISTS (SELECT 1 FROM identity.session s
                         WHERE s.account_id = a.id
                           AND s.revoked_at IS NULL
                           AND s.expires_at > ${now}
                           AND s.idle_expires_at > ${now}) AS live
          FROM identity.account a
          WHERE a.id = ${candidate.id}::uuid`;
        if (!recheck) continue; // cannot happen while the lock is held; be cheap and safe anyway
        if (recheck.email !== null) {
          continue; // a verification or claim committed while we waited — the account is kept
        }
        if (recheck.live) continue; // a live session appeared mid-run — hands off an active user
        const earliest = recheck.earliest ?? recheck.created_at;
        if (earliest.getTime() > cutoff.getTime()) continue; // no longer aged — cannot happen; cheap

        // Clinical residue first (attempts cascade to responses, profiles, plan items, comments).
        deletedPathways += await tx.subjectPathway
          .deleteMany({
            where: { subjectId: candidate.subject_id },
          })
          .then(({ count }) => count);
        deletedAttempts += await tx.assessmentAttempt
          .deleteMany({
            where: { subjectId: candidate.subject_id },
          })
          .then(({ count }) => count);
        // email: null is defence in depth — the predicate was already re-checked under the lock.
        deletedAccounts += await tx.account
          .deleteMany({
            where: { id: candidate.id, emailEnc: null },
          })
          .then(({ count }) => count);
      }
    }

    if (deletedAccounts + deletedAttempts + deletedPathways > 0) {
      await tx.auditLog.create({
        data: {
          action: "participant.guest.purged",
          metadata: {
            deletedAccounts,
            deletedAttempts,
            deletedPathways,
            retentionDays: GUEST_RETENTION_DAYS,
          },
        },
      });
    }
    return {
      ran: true,
      deletedAccounts,
      deletedAttempts,
      deletedPathways,
      deletedLedgerRows,
      cutoff,
    };
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const prisma = new PrismaClient({
    // The adapter sends Dates without an offset; pin the session to UTC whatever the DB default (D32).
    adapter: new PrismaPg({ connectionString: config.databaseUrl, options: "-c TimeZone=UTC" }),
  });
  try {
    const result = await purgeStaleGuests(prisma);
    if (!result.ran) {
      console.log("guest purge: another run holds the lock; nothing deleted");
      return;
    }
    console.log(
      `guest purge (cutoff ${result.cutoff.toISOString()}): ` +
        `${result.deletedAccounts} account(s), ${result.deletedAttempts} attempt(s), ` +
        `${result.deletedPathways} pathway row(s), ${result.deletedLedgerRows} expired ledger row(s) deleted`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

// `dist/cli/guest-purge.js` is the entrypoint; importing the module (tests) must not run the CLI.
if (require.main === module) void main();
