import { Injectable } from "@nestjs/common";
import type { Prisma, PrismaClient, SubjectPathway } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { ProblemError } from "../common/problem";

type Tx = Prisma.TransactionClient;

/**
 * Subject-level pathway state (data-model §5). The lock is the point of this service:
 *
 *  - `SELECT … FOR UPDATE` on the subject's row inside one transaction, so two concurrent result
 *    writes for the same subject serialise instead of both planning;
 *  - the transition is one-way. The database trigger refuses any move out of REFERRAL_ACTIVE, so
 *    even a direct UPDATE cannot reopen a self-guided path;
 *  - scope is the person, so a later attempt on a different case still reads REFERRAL_ACTIVE.
 */
@Injectable()
export class PathwayService {
  constructor(private readonly audit: AuditService) {}

  /** Locks (and creates on first use) the subject's pathway row. Call inside a transaction. */
  async lock(tx: Tx, subjectId: string): Promise<SubjectPathway> {
    // `INSERT … ON CONFLICT DO NOTHING` first: a missing row cannot be locked.
    await tx.$executeRaw`
      INSERT INTO clinical.subject_pathway (subject_id, state, updated_at)
      VALUES (${subjectId}::uuid, 'SELF_GUIDED', now())
      ON CONFLICT (subject_id) DO NOTHING
    `;
    // Only the locked row is read here; the row itself is then fetched through Prisma so the
    // camelCase field names of the model are guaranteed (a raw SELECT returns snake_case).
    const locked = await tx.$queryRaw<{ subject_id: string }[]>`
      SELECT subject_id FROM clinical.subject_pathway WHERE subject_id = ${subjectId}::uuid FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new Error(`subject_pathway row missing for ${subjectId} after insert`);
    }
    const row = await tx.subjectPathway.findUnique({ where: { subjectId } });
    if (!row) throw new Error(`subject_pathway row unreadable for ${subjectId} after lock`);
    return row;
  }

  /**
   * Applies a referral activation if one is due. Returns the state after the call.
   * Idempotent: activating an already-active subject changes nothing — and writes no second event.
   *
   * The state update and its audit row share the caller's transaction (data-model §5), so a failed
   * transaction leaves neither a transition nor a trail entry behind. The caller holds the row lock,
   * so two concurrent activating requests serialise: the second sees REFERRAL_ACTIVE and no-ops.
   */
  async activate(
    tx: Tx,
    pathway: SubjectPathway,
    activation: {
      ruleIds: string[];
      versionId: string;
      attemptId: string;
      /** Who triggered it, for the audit trail. Never clinical content. */
      accountId?: string;
    },
  ): Promise<"SELF_GUIDED" | "REFERRAL_ACTIVE"> {
    if (pathway.state === "REFERRAL_ACTIVE") return "REFERRAL_ACTIVE";
    if (activation.ruleIds.length === 0) return "SELF_GUIDED";

    await tx.subjectPathway.update({
      where: { subjectId: pathway.subjectId },
      data: {
        state: "REFERRAL_ACTIVE",
        ruleIds: activation.ruleIds,
        versionId: activation.versionId,
        attemptId: activation.attemptId,
      },
    });
    await this.audit.record("pathway.referral.activated", {
      tx,
      ...(activation.accountId ? { accountId: activation.accountId } : {}),
      // The target is the subject's pathway row, not the attempt: the state is subject-scoped.
      target: pathway.subjectId,
      metadata: {
        from: pathway.state,
        to: "REFERRAL_ACTIVE",
        ruleIds: activation.ruleIds,
        versionId: activation.versionId,
        attemptId: activation.attemptId,
      },
    });
    return "REFERRAL_ACTIVE";
  }

  async state(
    tx: Tx | PrismaClient,
    subjectId: string,
  ): Promise<"SELF_GUIDED" | "REFERRAL_ACTIVE"> {
    const row = await tx.subjectPathway.findUnique({ where: { subjectId } });
    return row?.state ?? "SELF_GUIDED";
  }

  /**
   * The closed list of operations a REFERRAL_ACTIVE subject is allowed to perform
   * (docs/data-model.md §5). Everything else answers 409 PATHWAY_REFERRAL_ACTIVE.
   *
   * Call it on every participant operation that touches the plan. Today the only such endpoints
   * are the attempt/result pair; the guard is here so plan, tracking, exercise and report endpoints
   * cannot be added without an explicit decision about their place in this matrix.
   */
  assertAllowed(state: "SELF_GUIDED" | "REFERRAL_ACTIVE", operation: PathwayOperation): void {
    if (state === "SELF_GUIDED") return;
    if (ALLOWED_IN_REFERRAL.has(operation)) return;
    throw ProblemError.pathwayReferralActive();
  }
}

export type PathwayOperation =
  | "result.read"
  | "result.write"
  | "comment.create"
  | "comment.read"
  | "attempt.start"
  | "plan.read"
  | "plan.mutate"
  | "tracking.write"
  | "emergency.report"
  | "exercise.start"
  | "report.read";

/**
 * The closed list a REFERRAL_ACTIVE subject may still perform (data-model §5). Every plan operation
 * — reading a self-guided plan, creating items, advancing a stage, self-guided recommendations —
 * answers 409 PATHWAY_REFERRAL_ACTIVE.
 *
 * What stays available, and why:
 *  - the referral text and its alert (`result.read`), and the new attempt that will produce it
 *    (`result.write`, `attempt.start`: reassessment is evaluated and stored, just without a plan);
 *  - the emergency action. It is split from `exercise.start` on purpose: an urgent alert must never
 *    depend on whether ordinary exercises happen to be enabled;
 *  - daily tracking and slips (`tracking.write`);
 *  - the clinician report and its sharing (`report.read`);
 *  - reviewer work on mock cases (`comment.create`, `comment.read`), which has no participant plan.
 */
const ALLOWED_IN_REFERRAL = new Set<PathwayOperation>([
  "result.read",
  "result.write",
  "comment.create",
  "comment.read",
  "attempt.start",
  "tracking.write",
  "emergency.report",
  "report.read",
]);
