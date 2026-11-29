import { Inject, Injectable } from "@nestjs/common";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import { GuestLockService } from "../common/guest-lock";
import { AuditService } from "../audit/audit.service";
import { Prisma } from "@prisma/client";
import { STAFF_ROLES } from "@masaha/assessment";
import type { components } from "@masaha/contracts";
import type { AuthContext } from "../auth/auth-context";
import { RateLimiter } from "../auth/rate-limit";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../db/prisma.service";
import { ResultService } from "../review/result.service";
import { rateLimited } from "../report/report.service";

type DataExport = components["schemas"]["DataExport"];
type ExportAttempt = components["schemas"]["ExportAttempt"];

/** At most 10 exports per account per hour (contract 0.15.0-draft, privacy block). */
export const EXPORT_LIMIT = { windowMs: 60 * 60_000, max: 10 } as const;

/**
 * exportMyData (contract 0.15.0-draft, privacy block): the caller's OWN stored records by the
 * contract's explicit inventory, in ONE read-only REPEATABLE READ transaction (one snapshot for
 * every part, the result projections included). Nothing else: no internal ids, no secrets
 * (password hash, sessions, share token hashes, registrations), no case-profile internals or
 * pathway rule ids, no audit log, no mock attempts, nobody else's rows. While the pathway is
 * REFERRAL_ACTIVE the whole export is redacted like the participant's own views: no plan items,
 * no daily-pick stage; a plan item's source is never exported.
 */
@Injectable()
export class ExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly results: ResultService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly accountLock: GuestLockService,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}

  /** 401 (guard) → 403 SURFACE_DISABLED / PARTICIPANT_ONLY / EMAIL_VERIFICATION_REQUIRED → 429. */
  async export(auth: AuthContext): Promise<DataExport> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (!this.limiter.take(`export:${auth.accountId}`, EXPORT_LIMIT.windowMs, EXPORT_LIMIT.max)) {
      throw rateLimited(EXPORT_LIMIT.windowMs / 1000);
    }
    const data = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return this.build(tx, auth);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    // That an export happened and for whom; nothing of what it held (ARENA-012b). Written under the
    // account lifecycle lock with the session re-checked: a deletion that committed after the
    // snapshot wins — the lock answers 401 and no export body leaves the server.
    await this.accountLock.run(auth, (tx) =>
      this.audit.record("privacy.export", { tx, accountId: auth.accountId }),
    );
    return data;
  }

  private async build(tx: Prisma.TransactionClient, auth: AuthContext): Promise<DataExport> {
    const subjectId = auth.subjectId;
    const account = await tx.account.findUnique({ where: { id: auth.accountId } });
    if (!account || !account.emailEnc || !account.emailVerifiedAt)
      throw ProblemError.unauthorized();
    const pathway = await tx.subjectPathway.findUnique({ where: { subjectId } });
    const referral = pathway?.state === "REFERRAL_ACTIVE";
    const [consents, settings, attempts, checkIns, lapses, sessions, uses, reads, picks, grants] =
      await Promise.all([
        tx.consent.findMany({
          where: { accountId: account.id },
          orderBy: [{ acceptedAt: "asc" }, { id: "asc" }],
        }),
        tx.trackingSettings.findUnique({ where: { subjectId } }),
        tx.assessmentAttempt.findMany({
          where: { subjectId, isMock: false },
          orderBy: [{ startedAt: "asc" }, { id: "asc" }],
          include: {
            version: true,
            responses: { orderBy: [{ createdAt: "asc" }, { itemKey: "asc" }] },
            planItems: { orderBy: [{ phase: "asc" }, { itemIndex: "asc" }] },
          },
        }),
        tx.checkIn.findMany({
          where: { subjectId },
          orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        }),
        tx.lapseEvent.findMany({
          where: { subjectId },
          orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        }),
        tx.exerciseSession.findMany({
          where: { subjectId },
          orderBy: [{ startedAt: "asc" }, { id: "asc" }],
        }),
        tx.emergencyUse.findMany({
          where: { subjectId },
          orderBy: [{ startedAt: "asc" }, { id: "asc" }],
        }),
        tx.readingLog.findMany({
          where: { subjectId },
          orderBy: [{ readAt: "asc" }, { id: "asc" }],
        }),
        tx.dailyPick.findMany({
          where: { subjectId },
          orderBy: [{ localDate: "asc" }, { id: "asc" }],
        }),
        tx.shareGrant.findMany({
          where: { subjectId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: { accesses: { orderBy: [{ at: "asc" }, { id: "asc" }] } },
        }),
      ]);

    const exported: ExportAttempt[] = [];
    for (const attempt of attempts) {
      const submitted = attempt.status === "submitted";
      const base = {
        attemptId: attempt.id,
        assessmentVersionId: attempt.assessmentVersionId,
        sex: attempt.sex,
        ageBand: attempt.ageBand,
        previousAttemptId: attempt.previousAttemptId,
        startedAt: attempt.startedAt.toISOString(),
        answers: attempt.responses.map((r) => ({
          itemKey: r.itemKey,
          value: r.value as ExportAttempt["answers"][number]["value"],
          answeredAt: r.createdAt.toISOString(),
        })),
        // Referral redaction: the participant's own views show no plan while the referral is active.
        planItems: referral
          ? []
          : attempt.planItems.map((p) => ({
              phase: p.phase,
              itemIndex: p.itemIndex,
              status: p.status,
            })),
      };
      exported.push(
        submitted
          ? ({
              ...base,
              status: "submitted",
              submittedAt: (attempt.completedAt ?? attempt.startedAt).toISOString(),
              // Exactly what getAttemptResult returns, from the same snapshot (live pathway rule).
              result: await this.results.participantResult(attempt, undefined, tx),
            } as ExportAttempt)
          : ({ ...base, status: attempt.status, submittedAt: null, result: null } as ExportAttempt),
      );
    }

    return {
      exportedAt: new Date().toISOString(),
      account: {
        name: this.crypto.decrypt(account.nameEnc),
        email: this.crypto.decrypt(account.emailEnc),
        phone: this.crypto.decryptNullable(account.phoneEnc),
        createdAt: account.createdAt.toISOString(),
        emailVerifiedAt: account.emailVerifiedAt.toISOString(),
        faith: account.faith,
        riskReminder: account.reminderRisk,
        checkInReminder: account.reminderCheckIn,
      },
      consents: consents.map((c) => ({
        consentKey: c.consentKey,
        textVersion: c.textVersion,
        accepted: c.accepted,
        acceptedAt: c.acceptedAt.toISOString(),
      })),
      pathway: pathway
        ? { state: pathway.state, updatedAt: pathway.updatedAt.toISOString() }
        : null,
      trackingSettings: settings
        ? { timeZone: settings.timeZone, startedOn: isoDate(settings.startedOn) }
        : null,
      attempts: exported,
      checkIns: checkIns.map((c) => ({
        id: c.id,
        versionId: c.versionId,
        occurredAt: c.occurredAt.toISOString(),
        localDate: isoDate(c.localDate),
        craving: c.craving,
        mood: c.mood,
        triggerKeys: c.triggerKeys,
        createdAt: c.createdAt.toISOString(),
      })),
      lapses: lapses.map((l) => ({
        id: l.id,
        versionId: l.versionId,
        occurredAt: l.occurredAt.toISOString(),
        localDate: isoDate(l.localDate),
        durationMinutes: l.durationMinutes,
        channelKey: l.channelKey,
        triggerKey: l.triggerKey,
        actionChannelKey: l.actionChannelKey,
        recordedAt: l.recordedAt.toISOString(),
        deletableUntil: l.deletableUntil.toISOString(),
      })),
      exerciseSessions: sessions.map((e) => ({
        id: e.id,
        versionId: e.versionId,
        exerciseKey: e.exerciseKey,
        startedAt: e.startedAt.toISOString(),
        endedAt: e.endedAt.toISOString(),
        localDate: isoDate(e.localDate),
        completedSteps: e.completedSteps,
        createdAt: e.createdAt.toISOString(),
      })),
      emergencyUses: uses.map((u) => ({
        id: u.id,
        versionId: u.versionId,
        toolKey: u.toolKey,
        cravingBefore: u.cravingBefore,
        cravingAfter: u.cravingAfter,
        startedAt: u.startedAt.toISOString(),
        endedAt: u.endedAt.toISOString(),
        localDate: isoDate(u.localDate),
        createdAt: u.createdAt.toISOString(),
      })),
      articleReads: reads.map((r) => ({
        id: r.id,
        versionId: r.versionId,
        articleKey: r.articleKey,
        readAt: r.readAt.toISOString(),
        localDate: isoDate(r.localDate),
        recordedAt: r.recordedAt.toISOString(),
      })),
      dailyPicks: picks.map((p) => ({
        id: p.id,
        localDate: isoDate(p.localDate),
        versionId: p.versionId,
        // Referral redaction: no self-guided stage anywhere while the referral is active.
        stage: referral ? null : p.stage,
        faith: p.faith,
        articleKey: p.articleKey,
        createdAt: p.createdAt.toISOString(),
      })),
      shares: grants.map((g) => ({
        id: g.id,
        scope: "report" as const,
        createdAt: g.createdAt.toISOString(),
        expiresAt: g.expiresAt.toISOString(),
        revokedAt: g.revokedAt ? g.revokedAt.toISOString() : null,
        accessCount: g.accessCount,
        lastAccessedAt: g.lastAccessedAt ? g.lastAccessedAt.toISOString() : null,
        opens: g.accesses.map((a) => ({
          kind: a.kind as "view" | "pdf",
          outcome: a.outcome as "served" | "expired" | "revoked" | "limited",
          at: a.at.toISOString(),
        })),
      })),
    };
  }
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
