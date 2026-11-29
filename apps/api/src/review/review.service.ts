import { Inject, Injectable } from "@nestjs/common";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import { reviewTargetsFromPayload } from "@masaha/assessment";
import type { Attempt, MockCase, ReviewComment, ReviewTargets } from "@masaha/contracts";
import { PrismaService } from "../db/prisma.service";
import { AuditService } from "../audit/audit.service";
import { VersionsService, type VersionRef } from "../versions/versions.service";
import { ProblemError } from "../common/problem";
import { hasPermission, type Permission } from "../common/permissions";
import type { AuthContext } from "../auth/auth-context";
import { itemTypeMatchesKey, knownItemKeys, type VersionPayloadShape } from "./item-keys";
import type { CreateCommentDto } from "./dto";

export interface ReviewCase {
  caseId: string;
  label: string;
  isMock: true;
  /** Compressed demo-case answers (a/b/c/m/sel/multi) — mock data only. */
  demoCase: Record<string, unknown>;
}

@Injectable()
export class ReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    private readonly audit: AuditService,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}

  /** Mock cases come from the pinned seed's `demoCases` — no other data source exists. */
  async mockCases(): Promise<MockCase[]> {
    const version = await this.versions.active();
    const cases = (version.payload as { demoCases?: { n: string }[] }).demoCases ?? [];
    return cases.map((demoCase, index) => ({
      caseId: `case-${index}`,
      label: demoCase.n,
      isMock: true as const,
    }));
  }

  /** The compressed demo case, read from the version passed in (never re-reads "the active one"). */
  static demoCaseOf(version: VersionRef, caseId: string): Record<string, unknown> {
    const cases = (version.payload as { demoCases?: Record<string, unknown>[] }).demoCases ?? [];
    const index = Number(caseId.replace(/^case-/, ""));
    const demoCase = Number.isInteger(index) ? cases[index] : undefined;
    if (!demoCase) throw ProblemError.notFound("mock case");
    return demoCase;
  }

  /**
   * Starts an attempt on a mock case with the version published *right now* (D25-1).
   *
   * The version is read **once** and that exact read is both what validates the case and what gets
   * pinned (review finding 5). Reading "the active version" twice leaves a window where a publish
   * between the reads validates case N against version A and pins version B — a case that may not
   * exist in B. The attempt's `assessmentVersionId` is immutable from then on (DB trigger), and so
   * is the version's payload and hash (trigger added by the same finding).
   */
  async startAttempt(auth: AuthContext, caseId: string): Promise<Attempt> {
    const version = await this.versions.active();
    ReviewService.demoCaseOf(version, caseId);

    const attempt = await this.prisma.$transaction(async (tx) => {
      // One attempt per reviewer per case keeps the reviewer's list scoped and idempotent.
      const existing = await tx.assessmentAttempt.findFirst({
        where: {
          subjectId: auth.subjectId,
          isMock: true,
          mockCaseId: caseId,
          assessmentVersionId: version.id,
        },
        orderBy: { startedAt: "desc" },
      });
      if (existing) return existing;
      return tx.assessmentAttempt.create({
        data: {
          subjectId: auth.subjectId,
          assessmentVersionId: version.id,
          isMock: true,
          mockCaseId: caseId,
        },
      });
    });

    await this.audit.record("attempt.started", {
      accountId: auth.accountId,
      target: attempt.id,
      metadata: { version: attempt.assessmentVersionId, caseId },
    });

    return {
      attemptId: attempt.id,
      assessmentVersionId: attempt.assessmentVersionId,
      startedAt: attempt.startedAt.toISOString(),
      isMock: attempt.isMock,
    };
  }

  /** Reviewers only ever see their own attempts; anyone else gets 404, not 403 (AT-01 negative). */
  async attemptForSubject(subjectId: string, attemptId: string) {
    const attempt = await this.prisma.assessmentAttempt.findFirst({
      where: { id: attemptId, subjectId },
      include: { version: true },
    });
    if (!attempt) throw ProblemError.notFound("attempt");
    return attempt;
  }

  async reviewTargets(subjectId: string, attemptId: string): Promise<ReviewTargets> {
    // The route accepts opaque ids; badly formed UUIDs must not turn into database errors.
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(attemptId)) {
      throw ProblemError.notFound("attempt");
    }
    const attempt = await this.prisma.assessmentAttempt.findFirst({
      where: { id: attemptId, subjectId, isMock: true },
      select: { id: true, assessmentVersionId: true, version: { select: { payload: true } } },
    });
    if (!attempt) throw ProblemError.notFound("attempt");
    return {
      attemptId: attempt.id,
      assessmentVersionId: attempt.assessmentVersionId,
      approvalStatus: "experimental",
      targets: reviewTargetsFromPayload(attempt.version.payload as VersionPayloadShape),
    };
  }

  async createComment(auth: AuthContext, dto: CreateCommentDto): Promise<ReviewComment> {
    if (!hasPermission(auth.permissions as Permission[], "review.comment")) {
      throw ProblemError.forbidden("PERMISSION_DENIED");
    }
    if (dto.assessmentVersionId !== undefined) {
      // Deriving the version server-side is a hard rule; a client-sent value is a bad request.
      throw ProblemError.badRequest(
        "assessmentVersionId is derived from the attempt and must not be sent",
      );
    }

    const attempt = await this.attemptForSubject(auth.subjectId, dto.attemptId);
    const payload = attempt.version.payload as VersionPayloadShape;

    const keys = knownItemKeys(payload);
    if (!keys.has(dto.itemKey))
      throw ProblemError.unprocessable("itemKey not present in the attempt's version");
    if (!itemTypeMatchesKey(dto.itemType, dto.itemKey)) {
      throw ProblemError.unprocessable("itemType does not match itemKey");
    }

    const comment = await this.prisma.reviewComment.create({
      data: {
        attemptId: attempt.id,
        // Derived from the attempt's pinned version, never from the request.
        assessmentVersionId: attempt.assessmentVersionId,
        itemType: dto.itemType,
        itemKey: dto.itemKey,
        bodyEnc: this.crypto.encrypt(dto.body),
        authorId: auth.accountId,
      },
    });
    await this.audit.record("review.comment.created", {
      accountId: auth.accountId,
      target: comment.id,
      metadata: {
        attemptId: attempt.id,
        itemKey: dto.itemKey,
        version: attempt.assessmentVersionId,
      },
    });
    return this.toComment(comment);
  }

  async listComments(
    auth: AuthContext,
    query: { attemptId?: string; itemKey?: string; assessmentVersionId?: string },
  ): Promise<ReviewComment[]> {
    const canApprove = hasPermission(auth.permissions as Permission[], "content.approve");
    const where: Record<string, unknown> = {};

    if (query.attemptId) {
      // Scope check first: another reviewer's attempt is invisible (404).
      const attempt = await this.prisma.assessmentAttempt.findUnique({
        where: { id: query.attemptId },
      });
      if (!attempt) throw ProblemError.notFound("attempt");
      if (!canApprove && attempt.subjectId !== auth.subjectId)
        throw ProblemError.notFound("attempt");
      where.attemptId = query.attemptId;
    } else if (!canApprove) {
      // A reviewer never sees comments outside their own attempts.
      const ownAttempts = await this.prisma.assessmentAttempt.findMany({
        where: { subjectId: auth.subjectId },
        select: { id: true },
      });
      where.attemptId = { in: ownAttempts.map((a) => a.id) };
    }

    if (query.itemKey) where.itemKey = query.itemKey;
    if (query.assessmentVersionId) where.assessmentVersionId = query.assessmentVersionId;

    const comments = await this.prisma.reviewComment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return comments.map((c) => this.toComment(c));
  }

  private toComment(comment: {
    id: string;
    attemptId: string;
    assessmentVersionId: string;
    itemType: string;
    itemKey: string;
    bodyEnc: string;
    authorId: string;
    createdAt: Date;
  }): ReviewComment {
    return {
      commentId: comment.id,
      attemptId: comment.attemptId,
      assessmentVersionId: comment.assessmentVersionId,
      itemType: comment.itemType as ReviewComment["itemType"],
      itemKey: comment.itemKey,
      body: this.crypto.decrypt(comment.bodyEnc),
      authorId: comment.authorId,
      createdAt: comment.createdAt.toISOString(),
    };
  }
}
