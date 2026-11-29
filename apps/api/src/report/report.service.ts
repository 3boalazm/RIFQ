import { GuestLockService } from "../common/guest-lock";
import { AuditService } from "../audit/audit.service";
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { Inject, Injectable } from "@nestjs/common";
import { STAFF_ROLES } from "@masaha/assessment";
import type {
  ReportShare,
  ReportShareCreated,
  ReportShareList,
  TherapistReport,
} from "@masaha/contracts";
import type { AuthContext } from "../auth/auth-context";
import { RateLimiter } from "../auth/rate-limit";
import { CLOCK, type Clock } from "../common/clock";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../db/prisma.service";
import { exercisesOf } from "../exercises/exercises.service";
import { windowFor } from "../insights/insight-rules";
import { participantLabels, type ResultLabelSource } from "../review/result.service";
import { listsOf, streakCounters } from "../tracking/tracking.service";
import { VersionsService, type VersionRef } from "../versions/versions.service";
import { topTriggers, trackingSummary, type ReportCheckIn, type ReportLapse } from "./report-rules";

/** Contract 0.14.0-draft limits (D48 defaults). */
export const SHARE_LIFETIMES = [1, 7, 14, 30] as const;
export const MAX_ACTIVE_SHARES = 5;
export const HISTORY_LIMIT = 12;
/** Shared-read limits (ticket ARENA-011): per client address, then per usable grant. */
export const ADDRESS_LIMIT = { windowMs: 10 * 60_000, max: 30 };
export const GRANT_LIMIT = { windowMs: 24 * 60 * 60_000, max: 200 };
const DAY_MS = 86_400_000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type SharedKind = "view" | "pdf";

/**
 * The therapist report and its sharing (ARENA-011, contract 0.14.0-draft, D48).
 *
 * The report is computed on read from the caller's own records every time — the participant's
 * view and a shared link alike — and no copy of it is stored. A share grant stores only the
 * SHA-256 of its token; the token is returned once, in the 201, and never logged.
 */
@Injectable()
export class ReportService {
  constructor(
    private readonly accountLock: GuestLockService,
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  // ──────────────────────────────────────────── gates

  /**
   * 401 (AuthGuard) → 403 SURFACE_DISABLED / PARTICIPANT_ONLY / EMAIL_VERIFICATION_REQUIRED → 409
   * CONSENT_VERSION_STALE (only when `consent`). No referral gate: data-model §5 keeps the report
   * and its sharing available during a referral. List and revoke skip the consent gate so the owner
   * can always see and revoke a live link.
   */
  private assertGates(auth: AuthContext, consent: boolean): void {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (consent && auth.pendingConsents.length > 0) throw ProblemError.consentsRequired();
  }

  // ──────────────────────────────────────────── the participant's own report

  async getReport(auth: AuthContext): Promise<TherapistReport> {
    this.assertGates(auth, true);
    return this.buildReport(auth.subjectId);
  }

  // ──────────────────────────────────────────── share grants

  async listShares(auth: AuthContext): Promise<ReportShareList> {
    this.assertGates(auth, false);
    const rows = await this.prisma.shareGrant.findMany({
      where: { subjectId: auth.subjectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return { shares: rows.map(shareOut) };
  }

  async createShare(auth: AuthContext, body: unknown): Promise<ReportShareCreated> {
    this.assertGates(auth, true);
    const input = objectBody(body, ["expiresInDays"]);
    if (!SHARE_LIFETIMES.includes(input.expiresInDays as never))
      throw invalidRequest(["/expiresInDays"]);
    const days = input.expiresInDays as number;
    const token = randomBytes(32).toString("base64url");
    const now = this.clock();
    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      // One creator at a time per subject, so two concurrent creates cannot make a sixth grant.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`share-grant:${auth.subjectId}`}, 0))`;
      const active = await tx.shareGrant.count({
        where: { subjectId: auth.subjectId, revokedAt: null, expiresAt: { gt: now } },
      });
      if (active >= MAX_ACTIVE_SHARES) {
        throw ProblemError.of(
          409,
          "too many active share links",
          "SHARE_LIMIT_REACHED",
          "Revoke a link before creating another one. Nothing was stored.",
        );
      }
      const grant = await tx.shareGrant.create({
        data: {
          subjectId: auth.subjectId,
          tokenHash: new Uint8Array(hashToken(token)),
          createdAt: now,
          expiresAt: new Date(now.getTime() + days * DAY_MS),
        },
      });
      // The share's id only: never the token, its hash or anything of the report (ARENA-012b).
      await this.audit.record("report.share.created", {
        tx,
        accountId: auth.accountId,
        target: grant.id,
        metadata: { expiresInDays: days },
      });
      return grant;
    });
    const out = shareOut(row);
    return { ...out, revokedAt: null, accessCount: 0, lastAccessedAt: null, token };
  }

  async revokeShare(auth: AuthContext, shareId: string): Promise<ReportShare> {
    this.assertGates(auth, false);
    // Not a UUID, another subject's grant or no grant at all: the same 404.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shareId)) {
      throw ProblemError.notFound("share");
    }
    const now = this.clock();
    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      // The row lock orders a revoke against a concurrent shared read of the same grant.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM clinical.share_grant
         WHERE id = ${shareId}::uuid AND subject_id = ${auth.subjectId}::uuid
         FOR UPDATE`;
      if (locked.length === 0) return null;
      const revoked = await tx.shareGrant.updateMany({
        where: { id: shareId, revokedAt: null },
        data: { revokedAt: now },
      });
      if (revoked.count > 0) {
        await this.audit.record("report.share.revoked", {
          tx,
          accountId: auth.accountId,
          target: shareId,
        });
      }
      return tx.shareGrant.findUnique({ where: { id: shareId } });
    });
    if (!row) throw ProblemError.notFound("share");
    return shareOut(row);
  }

  // ──────────────────────────────────────────── shared reads (no session)

  /**
   * Resolves a shared read AFTER the surface gate, the address limit and the schema check (done by
   * `shared-report.ts`, before the body is parsed or touched). Every lookup that finds a grant
   * writes one audit row; an unknown token writes none. Only a usable grant can hit the grant
   * limit, so expired and revoked tokens always answer the same 404 as unknown ones.
   */
  async resolveShared<T>(
    token: string,
    kind: SharedKind,
    produce: (
      grant: { subjectId: string; expiresAt: Date },
      db: Prisma.TransactionClient,
    ) => Promise<T>,
  ): Promise<T> {
    if (!TOKEN_PATTERN.test(token)) throw shareNotAvailable();
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { id: string; subject_id: string; expires_at: Date; revoked_at: Date | null }[]
        >`SELECT id, subject_id, expires_at, revoked_at FROM clinical.share_grant
           WHERE token_hash = ${hashToken(token)} FOR UPDATE`;
        // The clock is read AFTER the row lock is held: a read that queued behind a revoke or past
        // the expiry instant is judged by the moment it may proceed, not the moment it arrived.
        const now = this.clock();
        const grant = rows[0];
        if (!grant) return { kind: "unknown" as const };
        const owner = await tx.account.findFirst({
          where: { subjectId: grant.subject_id },
          select: { id: true },
        });
        if (!owner) return { kind: "unknown" as const };
        const audit = (result: "served" | "expired" | "revoked" | "limited") =>
          tx.shareAccess.create({ data: { grantId: grant.id, kind, outcome: result, at: now } });
        if (grant.revoked_at) {
          await audit("revoked");
          return { kind: "unavailable" as const };
        }
        if (grant.expires_at.getTime() <= now.getTime()) {
          await audit("expired");
          return { kind: "unavailable" as const };
        }
        if (
          !this.limiter.take(
            `share-grant:${grant.id}`,
            GRANT_LIMIT.windowMs,
            GRANT_LIMIT.max,
            now.getTime(),
          )
        ) {
          await audit("limited");
          return { kind: "limited" as const };
        }
        // The payload (the report, and the PDF for a pdf read) is produced while the lock is held,
        // and the read is counted and audited as served only once it exists: a failed build rolls
        // the whole transaction back, so the owner never sees an open that did not happen.
        // It reads through THIS transaction's connection: a build on the root client would need a
        // second pool connection while this one is held, and enough concurrent reads would exhaust
        // the pool with every transaction waiting on another.
        const payload = await produce(
          { subjectId: grant.subject_id, expiresAt: grant.expires_at },
          tx,
        );
        await tx.shareGrant.update({
          where: { id: grant.id },
          data: { accessCount: { increment: 1 }, lastAccessedAt: now },
        });
        await audit("served");
        return { kind: "served" as const, payload };
      },
      { timeout: 20_000 },
    );
    if (outcome.kind === "limited") throw rateLimited(GRANT_LIMIT.windowMs / 1000);
    if (outcome.kind !== "served") throw shareNotAvailable();
    return outcome.payload;
  }

  /** The address limit of the shared reads (applied before the body is parsed). */
  takeAddress(address: string): boolean {
    return this.limiter.take(
      `share-address:${address}`,
      ADDRESS_LIMIT.windowMs,
      ADDRESS_LIMIT.max,
      this.clock().getTime(),
    );
  }

  get reviewBuild(): boolean {
    return this.config.reviewBuild;
  }

  // ──────────────────────────────────────────── the report (computed on read)

  /** `db`: the client to read through — a shared read passes its grant transaction. */
  async buildReport(
    subjectId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<TherapistReport> {
    const now = this.clock();
    const versionCache = new Map<string, Promise<VersionRef | null>>();
    const versionOf = (id: string) => {
      if (!versionCache.has(id)) versionCache.set(id, this.versions.byIdIn(db, id));
      return versionCache.get(id)!;
    };

    const [settingsRow, pathway, attemptsDesc] = await Promise.all([
      db.trackingSettings.findUnique({ where: { subjectId } }),
      db.subjectPathway.findUnique({ where: { subjectId }, select: { state: true } }),
      db.assessmentAttempt.findMany({
        where: { subjectId, isMock: false, status: "submitted", caseProfile: { isNot: null } },
        orderBy: [{ completedAt: "desc" }, { id: "desc" }],
        take: HISTORY_LIMIT,
        include: { caseProfile: true },
      }),
    ]);
    const referral = pathway?.state === "REFERRAL_ACTIVE";
    const timeZone = settingsRow?.timeZone ?? null;
    const dateIn = (instant: Date) =>
      timeZone ? localDate(instant, timeZone) : instant.toISOString().slice(0, 10);

    // Score history, oldest first, each entry labelled from ITS OWN pinned version.
    const history: TherapistReport["scoreHistory"] = [];
    for (const attempt of [...attemptsDesc].reverse()) {
      const profile = attempt.caseProfile!;
      const version = await versionOf(attempt.assessmentVersionId);
      const stored = (profile.payload as { scores?: Record<string, number> }).scores ?? {};
      const labels = participantLabels(
        (version?.payload ?? {}) as ResultLabelSource,
        {
          attemptId: attempt.id,
          stage: profile.stage as 1 | 2 | 3,
          distressSource: profile.distressSource as never,
          scores: stored,
        },
        attempt.sex ?? undefined,
      );
      // Only the scores the version names (every score in the report carries its own label), in
      // the version's own order: severity dimensions, then impact domains.
      const scores: Record<string, number> = {};
      for (const key of scoreOrder((version?.payload ?? {}) as ResultLabelSource)) {
        if (labels.scores[key] && typeof stored[key] === "number") scores[key] = stored[key]!;
      }
      history.push({
        submittedOn: dateIn(attempt.completedAt ?? attempt.startedAt),
        assessmentVersionId: attempt.assessmentVersionId,
        stage: referral ? null : profile.stage,
        stageLabel: referral ? null : labels.stage,
        scores,
        labels: Object.fromEntries(Object.keys(scores).map((key) => [key, labels.scores[key]!])),
      } as TherapistReport["scoreHistory"][number]);
    }
    const latest = history[history.length - 1];
    const profile: TherapistReport["profile"] = latest
      ? ({
          submittedOn: latest.submittedOn,
          assessmentVersionId: latest.assessmentVersionId,
          pathwayState: referral ? "REFERRAL_ACTIVE" : "SELF_GUIDED",
          stage: latest.stage,
          stageLabel: latest.stageLabel,
        } as TherapistReport["profile"])
      : null;
    const dimensions = latest
      ? Object.keys(latest.scores).map((key) => ({ key, label: latest.labels[key]! }))
      : [];

    const empty = {
      tracking: {
        checkIns: 0,
        meanCraving: null,
        meanMood: null,
        lapses: 0,
        lapseDays: 0,
        currentStreakDays: 0,
        longestStreakDays: 0,
        totalCleanDays: 0,
      },
      adherence: { completedSessions: 0, activeDays: 0 },
    };
    if (!settingsRow) {
      return {
        generatedAt: now.toISOString(),
        timeZone: null,
        today: null,
        windowDays: 0,
        experimental: true,
        profile,
        dimensions,
        scoreHistory: history,
        ...empty,
        topTriggers: [],
      } as TherapistReport;
    }

    const startedOn = isoDate(settingsRow.startedOn);
    const today = localDate(now, settingsRow.timeZone);
    const { start, days } = windowFor(startedOn, today);
    const range = { gte: dateOnly(start), lte: dateOnly(today) };
    const [checkInRows, lapseRows, allLapseDates, sessions] = await Promise.all([
      db.checkIn.findMany({
        where: { subjectId, occurredAt: { lte: now }, localDate: range },
        select: {
          occurredAt: true,
          localDate: true,
          craving: true,
          mood: true,
          triggerKeys: true,
          versionId: true,
        },
      }),
      db.lapseEvent.findMany({
        where: { subjectId, occurredAt: { lte: now }, localDate: range },
        select: { occurredAt: true, localDate: true, triggerKey: true, versionId: true },
      }),
      // The streak counters read every lapse since the start, exactly as GET /tracking/streak.
      db.lapseEvent.findMany({
        where: { subjectId, localDate: { gte: dateOnly(startedOn), lte: dateOnly(today) } },
        select: { localDate: true },
      }),
      db.exerciseSession.findMany({
        where: { subjectId, endedAt: { lte: now }, localDate: range },
        select: { versionId: true, exerciseKey: true, completedSteps: true, localDate: true },
      }),
    ]);
    const checkIns: ReportCheckIn[] = checkInRows.map((row) => ({
      ...row,
      localDate: isoDate(row.localDate),
    }));
    const lapses: ReportLapse[] = lapseRows.map((row) => ({
      ...row,
      localDate: isoDate(row.localDate),
    }));

    // Completed exercise sessions: every step of the exercise as its own version defines it.
    const completed: string[] = [];
    for (const session of sessions) {
      const version = await versionOf(session.versionId);
      const exercise = exercisesOf((version?.payload ?? {}) as Record<string, unknown>).find(
        (e) => e.key === session.exerciseKey,
      );
      if (
        exercise &&
        exercise.steps.length > 0 &&
        session.completedSteps === exercise.steps.length
      ) {
        completed.push(isoDate(session.localDate));
      }
    }

    // Trigger titles by the /insights rule: the active version when it still has the key,
    // otherwise the newest record that named it.
    const active = await this.versions.activeIn(db);
    const activeTriggers = listsOf(active.payload).triggers;
    const triggers: TherapistReport["topTriggers"] = [];
    for (const top of topTriggers(checkIns, lapses)) {
      let title = activeTriggers.get(top.key)?.title;
      if (!title) {
        const source = await versionOf(top.source.versionId);
        title = source ? listsOf(source.payload).triggers.get(top.key)?.title : undefined;
      }
      triggers.push({ key: top.key, title: title ?? top.key, mentions: top.mentions });
    }

    return {
      generatedAt: now.toISOString(),
      timeZone: settingsRow.timeZone,
      today,
      windowDays: days,
      experimental: true,
      profile,
      dimensions,
      scoreHistory: history,
      tracking: {
        ...trackingSummary(checkIns, lapses),
        ...streakCounters(
          startedOn,
          today,
          allLapseDates.map((row) => isoDate(row.localDate)),
        ),
      },
      adherence: { completedSessions: completed.length, activeDays: new Set(completed).size },
      topTriggers: triggers,
    } as TherapistReport;
  }
}

// ──────────────────────────────────────────── helpers

/** Score keys in the version's order: `severity.dimensions[].key`, then `impact.<domain key>`. */
function scoreOrder(version: ResultLabelSource): string[] {
  return [
    ...(version.severity?.dimensions ?? []).map((d) => d.key),
    ...(version.impact?.domains ?? []).map((d) => `impact.${d.key}`),
  ];
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

function shareOut(row: {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  accessCount: number;
  lastAccessedAt: Date | null;
}): ReportShare {
  return {
    shareId: row.id,
    scope: "report",
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    accessCount: row.accessCount,
    lastAccessedAt: row.lastAccessedAt ? row.lastAccessedAt.toISOString() : null,
  };
}

export function shareNotAvailable(): ProblemError {
  return ProblemError.of(
    404,
    "share link not available",
    "SHARE_NOT_AVAILABLE",
    "This link is not available.",
  );
}

export function rateLimited(retryAfterSeconds: number): ProblemError {
  return new ProblemError(
    {
      type: "about:blank",
      title: "too many requests",
      status: 429,
      code: "RATE_LIMITED",
      detail: "Try again after the Retry-After interval.",
    },
    { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  );
}

export function objectBody(body: unknown, allowed: string[]): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidRequest(["/"]);
  // A property NAME is submitted input too: unknown names are reported as the root pointer.
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw invalidRequest(["/"]);
  return body as Record<string, unknown>;
}

export function invalidRequest(fields: string[]): ProblemError {
  return ProblemError.of(
    400,
    "request validation failed",
    undefined,
    `invalid: ${fields.join(", ")}`,
  );
}

function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

function dateOnly(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
