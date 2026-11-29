import { randomUUID } from "node:crypto";
import { SESSION_LIVENESS_SELECT, sessionIsLive } from "../auth/session-liveness";
import { Inject, Injectable } from "@nestjs/common";
import { STAFF_ROLES } from "@masaha/assessment";
import type { AuthContext } from "../auth/auth-context";
import { verifyPassword } from "../auth/crypto";
import { AuditService } from "../audit/audit.service";
import { lockAccount } from "../common/guest-lock";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../db/prisma.service";
import { invalidRequest, rateLimited } from "../report/report.service";
import { applyDeletion } from "./apply-deletion";
import { entryHash, GENESIS, LedgerAmbiguousError, sha256Hex, type LedgerEntry } from "./ledger";
import { DeletionReconciler } from "./reconciler";

/** The password budget: 5 wrong passwords in a fixed 15-minute window from the first one. */
export const DELETE_PASSWORD_BUDGET = { windowMs: 15 * 60_000, max: 5 } as const;
/** The global ledger lock (a transaction advisory lock), taken after the account row lock. */
export const LEDGER_LOCK_KEY = 880_012;

export function deletionUnavailable(): ProblemError {
  return ProblemError.of(
    503,
    "deletion unavailable",
    "DELETION_UNAVAILABLE",
    "Nothing was deleted. Try again later.",
  );
}

export function serviceNotReady(): ProblemError {
  return ProblemError.of(503, "service not ready", "SERVICE_NOT_READY", "Try again shortly.");
}

type Outcome =
  | { kind: "deleted" }
  | { kind: "wrong-password" }
  | { kind: "limited"; retryAfterSeconds: number }
  | { kind: "rejected" }
  | { kind: "unavailable" }
  | { kind: "not-ready" };

/**
 * deleteMyAccount (contract 0.15.1-draft, privacy block, D50/D51). Gate order: 401 (guard) →
 * 403 PERMISSION_DENIED (CSRF, middleware) / PARTICIPANT_SURFACE_DISABLED / PARTICIPANT_ONLY →
 * 400 → 503 DELETION_UNAVAILABLE (no store: no password verified or counted) → the account
 * lifecycle lock FOR UPDATE → 429 → 403 PASSWORD_INCORRECT → the ledger append → delete. No
 * consent, referral or email-verification check. The password and the email are never logged.
 */
@Injectable()
export class DeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reconciler: DeletionReconciler,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** The one password check of a delete (a method so tests can count argon2 verifications). */
  verify(hash: string, password: string): Promise<boolean> {
    return verifyPassword(hash, password);
  }

  async delete(auth: AuthContext, body: unknown): Promise<void> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    const password = this.parse(auth, body);
    const store = this.reconciler.store;
    const journal = this.reconciler.journal;
    if (!store || !journal || !this.reconciler.enabled) throw deletionUnavailable();
    if (!this.reconciler.ready) throw serviceNotReady();

    let operationId: string | null = null as string | null;
    let committedOffHost = false;
    let outcome: Outcome;
    try {
      outcome = await this.prisma.$transaction(
        async (tx): Promise<Outcome> => {
          await lockAccount(tx, auth.accountId, true);
          const session = await tx.session.findUnique({
            where: { id: auth.sessionId },
            select: SESSION_LIVENESS_SELECT,
          });
          if (!sessionIsLive(session)) {
            throw ProblemError.unauthorized();
          }
          const account = await tx.account.findUniqueOrThrow({ where: { id: auth.accountId } });

          if (account.passwordHash) {
            const now = Date.now();
            const start = account.deleteFailWindowStart?.getTime() ?? null;
            const inWindow = start !== null && now - start < DELETE_PASSWORD_BUDGET.windowMs;
            const count = inWindow ? account.deleteFailCount : 0;
            if (count >= DELETE_PASSWORD_BUDGET.max) {
              return {
                kind: "limited",
                retryAfterSeconds: (start! + DELETE_PASSWORD_BUDGET.windowMs - now) / 1000,
              };
            }
            if (!(await this.verify(account.passwordHash, password ?? ""))) {
              // Counted and COMMITTED although the answer is 403.
              await tx.account.update({
                where: { id: account.id },
                data: {
                  deleteFailWindowStart: inWindow ? account.deleteFailWindowStart : new Date(now),
                  deleteFailCount: count + 1,
                },
              });
              return { kind: "wrong-password" };
            }
          }

          // ONE serialized writer: account row → the global ledger lock → the conditional append.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LEDGER_LOCK_KEY})`;
          // Re-checked UNDER the lock: a delete queued behind one that failed never appends while
          // that failure is unreconciled (the failing one marks not-ready before it releases).
          if (!(await this.reconciler.mayAppend())) return { kind: "not-ready" };
          let last: Awaited<ReturnType<typeof store.last>>;
          try {
            last = await store.last();
          } catch {
            return { kind: "unavailable" }; // nothing was sent: no append, nothing deleted
          }
          const entry: LedgerEntry = {
            seq: (last?.seq ?? 0) + 1,
            accountHash: sha256Hex(account.id),
            subjectHash: sha256Hex(account.subjectId),
            deletedAt: new Date().toISOString(),
            prevHash: last?.entryHash ?? GENESIS,
          };
          const id = randomUUID();
          try {
            journal.start(id); // fsynced (file and directory) BEFORE the append is sent
          } catch {
            return { kind: "unavailable" }; // nothing was sent
          }
          operationId = id;
          this.reconciler.begin(id);
          try {
            const resolution = await store.append(entry, {
              operationId: id,
              epoch: this.reconciler.epoch ?? -1,
              expectedSeq: last?.seq ?? 0,
              expectedHash: last?.entryHash ?? GENESIS,
            });
            if (resolution === "rejected") return { kind: "rejected" };
            committedOffHost = true; // the point of no return has passed

            await applyDeletion(tx, account.id, account.subjectId);
            await tx.$executeRaw`
              INSERT INTO identity.deletion_ledger
                (seq, account_hash, subject_hash, deleted_at, prev_hash, entry_hash, operation_id)
              VALUES (${entry.seq}, decode(${entry.accountHash}, 'hex'), decode(${entry.subjectHash}, 'hex'),
                      ${new Date(entry.deletedAt)}, decode(${entry.prevHash}, 'hex'),
                      decode(${entryHash(entry)}, 'hex'), ${id}::uuid)
              ON CONFLICT (seq) DO NOTHING`;
            // ONE audit row: the action and the time only — no account id, email, subject or address.
            await this.audit.record("account.deleted", { tx });
            if (this.fault("before-db-commit")) {
              throw new Error("injected: failure before the database commit");
            }
            return { kind: "deleted" };
          } catch (error) {
            // Ambiguous answer, or a failure after the store committed: not ready BEFORE the
            // ledger lock is released (this transaction is still open).
            this.reconciler.markReconciling();
            throw error;
          }
        },
        { timeout: 30_000, maxWait: 30_000 },
      );
    } catch (error) {
      if (operationId || committedOffHost || error instanceof LedgerAmbiguousError) {
        // The outcome is pending: reconciliation resolves it (a commit failure lands here too).
        this.reconciler.markReconciling();
        if (operationId) this.reconciler.settle(operationId);
        throw serviceNotReady();
      }
      throw error;
    }

    if (operationId && (outcome.kind === "deleted" || outcome.kind === "rejected")) {
      try {
        journal.done(operationId, outcome.kind === "deleted" ? "committed" : "rejected");
      } catch {
        // The outcome is final but not journalled: reconcile (it resolves the id with the store).
        this.reconciler.markReconciling();
        this.reconciler.settle(operationId);
        throw serviceNotReady();
      }
      this.reconciler.settle(operationId);
    }
    switch (outcome.kind) {
      case "deleted":
        return;
      case "wrong-password":
        throw ProblemError.forbidden("PASSWORD_INCORRECT");
      case "limited":
        throw rateLimited(outcome.retryAfterSeconds);
      case "rejected":
      case "unavailable":
        throw deletionUnavailable();
      case "not-ready":
        throw serviceNotReady();
    }
  }

  /** `{ confirm: true, password? }`: password required for a registered account, absent for a guest. */
  private parse(auth: AuthContext, body: unknown): string | undefined {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidRequest(["/"]);
    const record = body as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "confirm" && key !== "password")) {
      throw invalidRequest(["/"]);
    }
    const fields: string[] = [];
    if (record.confirm !== true) fields.push("/confirm");
    const registered = !auth.guest;
    const password = record.password;
    if (registered) {
      if (typeof password !== "string" || password.length < 1 || password.length > 1024) {
        fields.push("/password");
      }
    } else if (password !== undefined) {
      fields.push("/password");
    }
    if (fields.length > 0) throw invalidRequest(fields);
    return typeof password === "string" ? password : undefined;
  }

  /** Fault-injection hooks, honoured only in tests (NODE_ENV=test). */
  private fault(name: "before-db-commit"): boolean {
    return this.config.nodeEnv === "test" && process.env.MASAHA_DELETION_FAULT === name;
  }
}
