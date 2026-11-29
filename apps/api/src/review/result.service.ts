import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type {
  CaseResult,
  MatchedRule,
  ParticipantResult,
  PlanPhase,
  Referral,
} from "@masaha/contracts";
import {
  buildQuestionnaire,
  evaluate,
  expandDemoCase,
  resolveWording,
  toAssessmentAnswers,
} from "@masaha/assessment";
import type {
  AnswerValue,
  AssessmentAnswers,
  AssessmentVersionData,
  MatchedRule as EngineRule,
} from "@masaha/assessment";
import type { Prisma } from "@prisma/client";
import type {
  AssessmentAttempt,
  AssessmentVersion,
  CaseProfile,
  SubjectPathway,
} from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import type { AuthContext } from "../auth/auth-context";
import { hasPermission, type Permission } from "../common/permissions";
import { ProblemError } from "../common/problem";
import { PathwayService } from "./pathway.service";

type AttemptWithVersion = AssessmentAttempt & { version: AssessmentVersion };
type PathwayState = "SELF_GUIDED" | "REFERRAL_ACTIVE";

/**
 * What a stored profile keeps. Deliberately **no** referral: the referral belongs to the subject's
 * pathway row and is replayed from it, so there is exactly one source of truth for it.
 */
interface StoredPayload {
  plan: PlanPhase[] | null;
  rawMatchedRules: MatchedRule[];
  scores: Record<string, number>;
}

/**
 * Case result (ARENA-002). Everything is computed from the attempt's **pinned** version, never
 * from whatever version is active now. The pathway transition and the CaseProfile row are written
 * in one transaction under a `SELECT … FOR UPDATE` on the subject's row.
 *
 * REFERRAL_ACTIVE is subject-scoped (data-model §5), so the referral a caller sees belongs to the
 * *subject*, not to the attempt being viewed. It is therefore replayed from the activation attempt,
 * version and rule ids recorded on `SubjectPathway`. Reading it from the viewed attempt produced
 * both bugs the review found: an earlier self-guided attempt returned `referral: null`, and a later
 * attempt that matched nothing returned an empty referral object.
 */
@Injectable()
export class ResultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pathway: PathwayService,
  ) {}

  /**
   * What a participant receives (ARENA-005 `ParticipantResult`): the stored profile plus the
   * subject's **live** pathway state, never `rawMatchedRules`.
   *
   * `profile` is passed in when the caller has just written it inside its own transaction (submit),
   * so the response describes the same commit it made.
   */
  async participantResult(
    attempt: AttemptWithVersion,
    profile?: CaseProfile,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<ParticipantResult> {
    const stored =
      profile ?? (await db.caseProfile.findUnique({ where: { attemptId: attempt.id } }));
    // A participant attempt is evaluated exactly once, in `submit`, in the same transaction that
    // stores the profile. A read never computes one: for a real attempt a missing profile is a
    // server-side inconsistency, not something to paper over with a fresh evaluation.
    if (!stored) {
      throw new Error(
        `attempt ${attempt.id} has no stored profile; a participant result is never computed on read`,
      );
    }
    return toParticipantResult(
      await this.toContract(attempt, stored, false, db),
      attempt.version.payload as unknown as ResultLabelSource,
      attempt.sex ?? undefined,
    );
  }

  async forAttempt(auth: AuthContext, attempt: AttemptWithVersion): Promise<CaseResult> {
    const isReviewer = hasPermission(auth.permissions as Permission[], "review.comment");
    const isApprover = hasPermission(auth.permissions as Permission[], "content.approve");
    const seesRawRules = attempt.isMock && (isReviewer || isApprover);

    // A real attempt has a result only once it is submitted: before that the read is a 404 and
    // nothing is written. The old code evaluated here instead, which persisted a profile from
    // whatever answers happened to be saved and — far worse — could activate a one-way referral
    // before the participant ever submitted (review finding).
    if (!attempt.isMock && attempt.status !== "submitted") throw ProblemError.resultNotSubmitted();

    const stored = await this.prisma.caseProfile.findUnique({
      where: { attemptId: attempt.id },
    });
    if (stored) return this.toContract(attempt, stored, seesRawRules);
    if (!attempt.isMock) {
      throw new Error(`attempt ${attempt.id} is submitted without a stored profile`);
    }

    // Lazy evaluation belongs to the reviewer's mock cases only (ARENA-002/003), where the "answers"
    // are the case definition itself and the pathway is the separate mock key.
    return this.toContract(
      attempt,
      await this.computeAndStore(attempt, auth.accountId),
      seesRawRules,
    );
  }

  /** One transaction: lock the subject, evaluate with the pinned version, persist, transition. */
  private async computeAndStore(
    attempt: AttemptWithVersion,
    accountId?: string,
  ): Promise<CaseProfile> {
    return this.prisma.$transaction((tx) => this.computeAndStoreIn(tx, attempt, accountId));
  }

  /**
   * The same work as `computeAndStore`, inside a transaction the caller already holds.
   *
   * ARENA-005 submit needs the profile, the pathway transition, the plan items and the attempt's
   * `submitted` status to commit or roll back together, so the attempt row lock and the profile
   * write must share one transaction. Extracted instead of duplicated: every route evaluates a
   * version in exactly one place.
   */
  async computeAndStoreIn(
    tx: Prisma.TransactionClient,
    attempt: AttemptWithVersion,
    accountId?: string,
  ): Promise<CaseProfile> {
    const data = attempt.version.payload as unknown as AssessmentVersionData;
    const answers = await this.answersFor(tx, attempt, data);
    const lock = await this.pathway.lock(tx, pathwayKey(attempt));
    // Re-read inside the lock: a concurrent request may have just written this profile.
    const existing = await tx.caseProfile.findUnique({ where: { attemptId: attempt.id } });
    if (existing) return existing;

    const result = evaluate(data, answers, { pathwayState: lock.state });
    // The state write and its audit row commit with the profile, or neither does (§5).
    const state = await this.pathway.activate(tx, lock, {
      ruleIds: result.referralRuleIds,
      versionId: attempt.assessmentVersionId,
      attemptId: attempt.id,
      ...(accountId ? { accountId } : {}),
    });

    // REFERRAL_ACTIVE is one-way and never carries a self-guided plan. The engine already
    // returns plan: null; this refuses to persist one even if that ever regresses.
    const plan = state === "REFERRAL_ACTIVE" ? null : result.plan;
    const fired: EngineRule[] = result.rawMatchedRules;

    const payload: StoredPayload = {
      plan,
      rawMatchedRules: result.rawMatchedRules,
      scores: scoresOf(result.profile),
    };

    return tx.caseProfile.create({
      data: {
        attemptId: attempt.id,
        assessmentVersionId: attempt.assessmentVersionId,
        stage: result.profile.stage,
        scores: payload.scores,
        ladder: result.profile.ladder,
        distressSource: result.profile.path,
        matchedRuleIds: fired.filter((rule) => !rule.activatesReferral).map((rule) => rule.ruleId),
        rawMatchedRuleIds: fired.map((rule) => rule.ruleId),
        payload: payload as unknown as object,
      },
    });
  }

  /**
   * Mock attempts carry a compressed demo case; a real attempt carries per-item responses saved
   * through `PUT /assessment/attempts/{id}/items` (ARENA-005). Both end up as the engine's answer
   * model, so a pinned version is evaluated one way only.
   *
   * The item list is rebuilt from the **attempt's** version and sex, which is what makes the stored
   * rows mean the same thing on every read: a later publish cannot re-interpret an answer.
   */
  private async answersFor(
    tx: Prisma.TransactionClient | PrismaService,
    attempt: AttemptWithVersion,
    data: AssessmentVersionData,
  ): Promise<AssessmentAnswers> {
    if (attempt.isMock) {
      const index = Number((attempt.mockCaseId ?? "").replace(/^case-/, ""));
      const demoCase = (data.demoCases ?? [])[index];
      if (!demoCase) throw ProblemError.notFound("mock case");
      return expandDemoCase(data, demoCase);
    }

    const responses = await tx.assessmentResponse.findMany({
      where: { attemptId: attempt.id },
      select: { itemKey: true, value: true },
    });
    const items = buildQuestionnaire(data, attempt.sex ?? undefined);
    const answers = new Map<string, AnswerValue>(
      responses.map((row) => [row.itemKey, row.value as AnswerValue]),
    );
    return toAssessmentAnswers(items, answers, attempt.sex ?? undefined);
  }

  /**
   * Replays the referral from the facts recorded at activation: the rule ids on `SubjectPathway`,
   * and the *pinned* version that produced them. The texts are that version's rule advice; urgency
   * is that version's `pathway.urgentRules`. No re-evaluation is needed, so this is the same answer
   * for every attempt of the subject — earlier, later, triggering or not.
   */
  private async activationReferral(
    row: SubjectPathway,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<Referral | null> {
    if (row.ruleIds.length === 0) return null;
    const version = row.versionId
      ? await db.assessmentVersion.findUnique({ where: { id: row.versionId } })
      : null;
    // A pathway row without a readable version cannot be explained to anyone; say so loudly
    // instead of inventing an empty referral.
    if (!version) {
      throw new Error(
        `subject pathway for ${row.subjectId} is REFERRAL_ACTIVE without a readable version`,
      );
    }

    const data = version.payload as unknown as AssessmentVersionData;
    const rules = data.rules ?? [];
    const adviceOf = new Map(rules.map((rule) => [rule.id, rule.advice]));
    const urgentRules = new Set(data.pathway?.urgentRules ?? []);

    const ruleIds = row.ruleIds.filter((id) => adviceOf.has(id));
    return {
      ruleIds,
      texts: ruleIds.map((id) => adviceOf.get(id) as string).filter(Boolean),
      urgent: ruleIds.some((id) => urgentRules.has(id)),
    };
  }

  private async toContract(
    attempt: AttemptWithVersion,
    profile: CaseProfile,
    seesRawRules: boolean,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<CaseResult> {
    const payload = profile.payload as unknown as StoredPayload;
    const all = payload.rawMatchedRules ?? [];

    // Subject-level, read live: a later attempt can close the pathway for every earlier plan.
    const row = await db.subjectPathway.findUnique({
      where: { subjectId: pathwayKey(attempt) },
    });
    const pathwayState: PathwayState = row?.state ?? "SELF_GUIDED";
    // …and the referral text, ids and urgency come from the activation, not from this attempt.
    const referral =
      pathwayState === "REFERRAL_ACTIVE" && row ? await this.activationReferral(row, db) : null;

    // Reviewers on mock attempts see every fired rule; a participant in REFERRAL_ACTIVE sees only
    // what the referral is based on (contract: matchedRules is "rules shown to this caller").
    const visible = seesRawRules
      ? all
      : pathwayState === "REFERRAL_ACTIVE"
        ? all.filter((rule) => rule.activatesReferral)
        : all;

    return {
      attemptId: attempt.id,
      assessmentVersionId: attempt.assessmentVersionId,
      stage: profile.stage as 1 | 2 | 3,
      scores: payload.scores ?? {},
      ladder: profile.ladder,
      distressSource: profile.distressSource as CaseResult["distressSource"],
      matchedRules: visible,
      ...(seesRawRules ? { rawMatchedRules: all } : {}),
      // The plan is closed subject-wide, so it is withheld from every caller once active.
      plan: pathwayState === "REFERRAL_ACTIVE" ? null : payload.plan,
      referral,
      pathwayState,
      approvalStatus: "experimental",
    };
  }
}

/**
 * Projects a stored `CaseResult` onto the participant shape, by the subject's **live** pathway state
 * (contract `ParticipantResult`, `additionalProperties: false`):
 *
 *  - `SELF_GUIDED` carries the profile — stage, scores, ladder, distress source — with the plan;
 *  - `REFERRAL_ACTIVE` carries the referral only: no stage, no scores, no self-guided plan, and
 *    `matchedRules` reduced to the referral rules (data-model §5 "لا تُرسل توصيات الخطة الذاتية").
 *
 * `rawMatchedRules` is never part of it, on either variant.
 */
export function toParticipantResult(
  result: CaseResult,
  version: ResultLabelSource,
  sex?: string,
): ParticipantResult {
  if (result.pathwayState === "REFERRAL_ACTIVE") {
    if (!result.referral) {
      throw new Error(
        `attempt ${result.attemptId} is REFERRAL_ACTIVE without a readable referral; refusing to send an empty alert`,
      );
    }
    return {
      attemptId: result.attemptId,
      assessmentVersionId: result.assessmentVersionId,
      pathwayState: "REFERRAL_ACTIVE",
      plan: null,
      referral: result.referral,
      matchedRules: (result.matchedRules ?? []).filter((rule) => rule.activatesReferral),
      approvalStatus: result.approvalStatus,
    };
  }
  return {
    attemptId: result.attemptId,
    assessmentVersionId: result.assessmentVersionId,
    stage: result.stage,
    scores: result.scores,
    labels: participantLabels(version, result, sex),
    ladder: result.ladder,
    distressSource: result.distressSource,
    pathwayState: "SELF_GUIDED",
    matchedRules: result.matchedRules ?? [],
    plan: result.plan ?? [],
    referral: null,
    approvalStatus: result.approvalStatus,
  };
}

/** The parts of a pinned version payload the participant labels are read from. */
export interface ResultLabelSource {
  stages?: Record<string, unknown[]>;
  distressSource?: Record<string, unknown>;
  severity?: { dimensions?: { key: string; title?: unknown }[] };
  impact?: { domains?: { key: string; title?: unknown }[] };
}

/**
 * Display wording for a self-guided result (contract 0.8.0-draft `ParticipantResultLabels`),
 * verbatim from the attempt's PINNED version — the client never carries its own clinical labels:
 * `stages[stage][1]`, `distressSource[code]`, and the title of every score key the version names
 * (`severity.dimensions[].title` for `<key>`, `impact.domains[].title` for `impact.<key>`).
 * A stage without a name is a broken version and is refused rather than sent blank.
 */
export function participantLabels(
  version: ResultLabelSource,
  result: Pick<CaseResult, "attemptId" | "stage" | "distressSource" | "scores">,
  sex?: string,
): { stage: string; distressSource?: string; scores: Record<string, string> } {
  const text = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") return resolveWording(value as never, sex);
    return "";
  };
  const stage = text(version.stages?.[String(result.stage)]?.[1]);
  if (!stage) {
    throw new Error(
      `attempt ${result.attemptId}: stage ${String(result.stage)} has no name in its pinned version`,
    );
  }
  const titles = new Map<string, string>();
  for (const dimension of version.severity?.dimensions ?? []) {
    const title = text(dimension.title);
    if (title) titles.set(dimension.key, title);
  }
  for (const domain of version.impact?.domains ?? []) {
    const title = text(domain.title);
    if (title) titles.set(`impact.${domain.key}`, title);
  }
  const scores: Record<string, string> = {};
  for (const key of Object.keys(result.scores ?? {})) {
    const title = titles.get(key);
    if (title) scores[key] = title;
  }
  const distress = result.distressSource
    ? text(version.distressSource?.[result.distressSource])
    : "";
  return { stage, ...(distress ? { distressSource: distress } : {}), scores };
}

/**
 * The SubjectPathway row an attempt reads and writes. Real attempts use the subject itself
 * (data-model §5). Mock attempts use a separate, deterministic key derived from the subject, so a
 * reviewer's mock cases can never move the subject's real pathway (contract #16): a later
 * participant attempt by the same subject starts from its own SELF_GUIDED state. Mock cases of one
 * reviewer still share one mock pathway, so the one-way, subject-level semantics stay testable.
 */
export function pathwayKey(attempt: { subjectId: string; isMock: boolean }): string {
  return attempt.isMock ? mockPathwayKey(attempt.subjectId) : attempt.subjectId;
}

/**
 * The mock pathway key: the first 16 bytes of sha256("masaha-mock-pathway:" + subjectId) as a UUID
 * (version 8, RFC 9562 variant). Must stay byte-identical to clinical.mock_pathway_key() in
 * migration 0002, which moved rows the old code wrote; an integration test compares the two.
 */
export function mockPathwayKey(subjectId: string): string {
  const bytes = createHash("sha256")
    .update(`masaha-mock-pathway:${subjectId}`, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Contract `scores` is a flat number map: dimension/domain scores plus the totals. */
function scoresOf(profile: Record<string, unknown>): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const [key, value] of Object.entries((profile.by as Record<string, number>) ?? {})) {
    scores[key] = value;
  }
  for (const [key, value] of Object.entries((profile.imp as Record<string, number>) ?? {})) {
    scores[`impact.${key}`] = value;
  }
  for (const key of ["total", "impTotal", "dys", "icdN", "mi", "esc", "session"]) {
    const value = profile[key];
    if (typeof value === "number") scores[key] = value;
  }
  return scores;
}
