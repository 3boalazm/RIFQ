import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";

export type AuditAction =
  | "invite.issued"
  | "invite.accepted"
  | "invite.revoked"
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "account.deleted"
  | "review.comment.created"
  | "attempt.started"
  | "attempt.submitted"
  | "pathway.referral.activated"
  | "owner.created"
  | "participant.guest.started"
  | "participant.register.requested"
  | "participant.resend.requested"
  | "participant.email.verified"
  | "participant.claim"
  | "participant.guest.purged"
  | "tracking.lapse.deleted"
  // ARENA-012b (docs/security/audit-coverage.md): who did it and to which id, never content.
  | "version.published"
  | "report.share.created"
  | "report.share.revoked"
  | "privacy.export";

/** Append-only audit trail. Never stores clinical content, only ids and counters. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Pass `tx` when the event must commit or roll back with the change it describes
   * (data-model §5: the pathway transition and its audit row are one transaction).
   */
  async record(
    action: AuditAction,
    opts: {
      accountId?: string;
      target?: string;
      metadata?: Record<string, unknown>;
      tx?: Prisma.TransactionClient;
    } = {},
  ) {
    const db = opts.tx ?? this.prisma;
    await db.auditLog.create({
      data: {
        action,
        ...(opts.accountId ? { accountId: opts.accountId } : {}),
        ...(opts.target ? { target: opts.target } : {}),
        ...(opts.metadata ? { metadata: opts.metadata as never } : {}),
      },
    });
  }
}
