import { Injectable, Inject } from "@nestjs/common";
import type {
  AssessmentAttemptDetail,
  AttemptItem,
  AttemptItems,
  ParticipantResult,
  Schemas,
} from "@masaha/contracts";
import {
  QuestionnaireError,
  buildQuestionnaire,
  missingItemKeys,
  rejectedAnswerKeys,
  type AnswerValue,
  type AssessmentVersionData,
  type QuestionnaireItem,
} from "@masaha/assessment";
import type { AssessmentAttempt, AssessmentVersion, Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import { AuditService } from "../audit/audit.service";
import { VersionsService, type VersionRef } from "../versions/versions.service";
import { ResultService } from "../review/result.service";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { GuestLockService } from "../common/guest-lock";
import type { AuthContext } from "../auth/auth-context";

/** What a mutating participant operation runs inside: Prisma transaction client or the client. */
type QueryClient = Prisma.TransactionClient | PrismaService;

type AttemptWithVersion = AssessmentAttempt & { version: AssessmentVersion };

/** A UUID check that keeps an opaque path parameter from becoming a database error (404, not 500). */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** `ageBand` the flow refuses outright; every other value is checked against the version. */
const UNDER_18 = "under-18";

/** One submitted answer as the request carries it, before validation. */
interface SubmittedAnswer {
  itemKey: string;
  value: unknown;
}

/**
 * The participant path (ARENA-005a): start → items → save answers → submit → result → reassessment.
 *
 * Everything here is double-gated and the gates are in a fixed order, because each one leaks
 * something if it is checked late:
 *
 *  1. authentication (the controller's `AuthGuard`, 401);
 *  2. `PARTICIPANT_SURFACE_DISABLED` in the review build — before any read of a resource, otherwise
 *     a disabled surface still answers "does this attempt exist?";
 *  3. the under-18 gate at start, **before anything is written** (AGENTS §9);
 *  4. ownership: an attempt that is not the caller's own is 404, exactly like an unknown id.
 *
 * The assessment itself is not re-implemented here: `ResultService` evaluates the attempt's pinned
 * version, transitions the subject's pathway in the same transaction and projects the participant
 * shape. This service only owns the attempt lifecycle around it.
 */
@Injectable()
export class ParticipantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    private readonly results: ResultService,
    private readonly audit: AuditService,
    private readonly guestLock: GuestLockService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** 403 until a participant build; the contract puts this before every resource read. */
  assertSurface(): void {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
  }

  // ------------------------------------------------------------------ start / list

  /**
   * Starts a self-assessment, pinning the version published **at this moment** (D25-1).
   *
   * Order is the contract's: review build → under-18 (nothing stored) → `ageBand`/`sex` against the
   * pinned version's audience (422). The gate values are recorded on the attempt so the wording and
   * a later reassessment do not depend on the client sending them again.
   */
  async start(auth: AuthContext, body: unknown): Promise<AssessmentAttemptDetail> {
    const input = (body ?? {}) as {
      assessmentVersionId?: unknown;
      ageBand?: unknown;
      sex?: unknown;
    };

    // AGENTS §9: no attempt, no answer, no clinical row — the caller writes nothing before this.
    if (typeof input.ageBand === "string" && input.ageBand.trim().toLowerCase() === UNDER_18) {
      throw ProblemError.under18();
    }

    // The guest lock first (mutating guest request): once held, the session is re-checked and
    // the subject is the caller's, so the claim cannot move an attempt half-way into a start.
    return this.guestLock.run(auth, async (tx) => {
      const version = await this.versions.activeIn(tx);
      // D36: the start is bound to the audience the participant saw. A publish between the gate and
      // the start (same codes, different wording, say) is refused before anything is written; the
      // client loads the gate again and the participant confirms.
      if (typeof input.assessmentVersionId !== "string" || !input.assessmentVersionId.trim()) {
        throw ProblemError.unprocessable(
          "assessmentVersionId is required: send the one getParticipantAudience returned",
        );
      }
      if (input.assessmentVersionId.trim() !== version.id) throw ProblemError.audienceStale();
      const data = version.payload as unknown as AssessmentVersionData;
      const ageBand = typeof input.ageBand === "string" ? input.ageBand.trim() : "";
      const sex = typeof input.sex === "string" ? input.sex.trim() : "";
      const ageBands = data.audience?.ageBands ?? [];
      const sexes = data.audience?.sex ?? [];

      if (!ageBands.includes(ageBand)) {
        throw ProblemError.unprocessable(
          `ageBand must be one of the pinned version's audience.ageBands (${ageBands.join(", ")})`,
        );
      }
      if (!sexes.includes(sex)) {
        throw ProblemError.unprocessable(
          `sex must be one of the pinned version's audience.sex values (${sexes.join(", ")})`,
        );
      }

      // Build the item list BEFORE writing anything: a version whose questionnaire cannot be built
      // (a scale item with no scale, unreadable scale prose) must not leave an attempt and an audit
      // row behind that every later read would then fail on (review finding). Publication validates
      // the same document, so this is the last line of defence, not the first.
      const items = this.itemsOf(version, sex);

      const attempt = await tx.assessmentAttempt.create({
        data: {
          subjectId: auth.subjectId,
          assessmentVersionId: version.id,
          isMock: false,
          sex,
          ageBand,
        },
        include: { version: true },
      });
      await this.audit.record("attempt.started", {
        tx,
        accountId: auth.accountId,
        target: attempt.id,
        metadata: { version: attempt.assessmentVersionId, participant: true },
      });

      return this.toDetail(attempt, items);
    });
  }

  /** The caller's own participant attempts, most recent first. Never another subject's. */
  async list(auth: AuthContext): Promise<AssessmentAttemptDetail[]> {
    const attempts = await this.prisma.assessmentAttempt.findMany({
      where: { subjectId: auth.subjectId, isMock: false },
      orderBy: [{ startedAt: "desc" }],
      include: { version: true, _count: { select: { responses: true } } },
    });
    const totals = new Map<string, QuestionnaireItem[]>();
    return attempts.map((attempt) => {
      const items =
        totals.get(attempt.assessmentVersionId) ?? this.itemsOf(attempt.version, attempt.sex);
      totals.set(attempt.assessmentVersionId, items);
      return this.toDetail(attempt, items, attempt._count.responses);
    });
  }

  // ------------------------------------------------------------------ items / answers

  /** The item list of the pinned version, in order, with the answers saved so far. */
  async items(
    auth: AuthContext,
    attemptId: string,
    query: QueryClient = this.prisma,
  ): Promise<AttemptItems> {
    const attempt = await this.attemptForSubject(auth, attemptId, query);
    const items = this.itemsOf(attempt.version, attempt.sex);
    const responses = await query.assessmentResponse.findMany({
      where: { attemptId: attempt.id },
      // Stable order for a set of answers: creation time, then the key.
      orderBy: [{ createdAt: "asc" }, { itemKey: "asc" }],
      select: { itemKey: true, value: true },
    });
    const answers = responses.map((row) => ({
      itemKey: row.itemKey,
      value: row.value as AnswerValue,
    }));
    return {
      attemptId: attempt.id,
      assessmentVersionId: attempt.assessmentVersionId,
      items: items.map(toContractItem),
      answers,
      missingItemKeys: missingItemKeys(
        items,
        answers.map((answer) => answer.itemKey),
      ),
    };
  }

  /**
   * Saves a batch of answers. Validation is all-or-nothing: an unknown key or an out-of-range value
   * refuses the whole batch with 422 `ANSWER_REJECTED`, naming every rejected key, because a
   * partially saved batch leaves the participant unable to tell what the server kept.
   *
   * A submitted attempt is closed (409 `ATTEMPT_SUBMITTED`); the check runs under a row lock so a
   * concurrent submit cannot slip a last answer in between the check and the write.
   */
  async saveAnswers(
    auth: AuthContext,
    attemptId: string,
    body: unknown,
  ): Promise<AttemptItems> {
    return this.guestLock.run(auth, async (tx) => {
      // The attempt is re-read under the guest-account lock: if a claim moved it in between, this
      // finds nothing (404) instead of writing under the old subject.
      const attempt = await this.attemptForSubject(auth, attemptId, tx);
      this.assertOpen(attempt.status);

      const items = this.itemsOf(attempt.version, attempt.sex);
      const entries = this.readAnswers(body);

      const rejected = rejectedAnswerKeys(
        items,
        entries.map((entry, index) => ({
          // An entry with no usable key cannot be named by key; the position names it unambiguously.
          itemKey: entry.itemKey || `answers[${index}]`,
          value: entry.value,
        })),
      );
      if (rejected.length > 0) throw ProblemError.answerRejected(rejected);

      const rows = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM clinical.assessment_attempt WHERE id = ${attempt.id}::uuid FOR UPDATE
      `;
      if (!rows[0]) throw ProblemError.notFound("attempt");
      this.assertOpen(rows[0].status);

      for (const entry of entries) {
        const value = entry.value as AnswerValue;
        await tx.assessmentResponse.upsert({
          where: { attemptId_itemKey: { attemptId: attempt.id, itemKey: entry.itemKey } },
          create: { attemptId: attempt.id, itemKey: entry.itemKey, value: value as never },
          update: { value: value as never },
        });
      }

      return this.items(auth, attempt.id, tx);
    });
  }

  // ------------------------------------------------------------------ submit / result

  /**
   * Submits the attempt. The first submit evaluates the **pinned** version once and stores the
   * profile, the pathway transition (if a referral rule fired), the plan items and the attempt's
   * status in one transaction; a repeat submit stores nothing new and never re-evaluates.
   *
   * The response is not a replay: it is built from the stored profile plus the subject's LIVE
   * pathway state, so an earlier self-guided plan is never returned again once the subject has been
   * referred by any attempt (contract, data-model §5).
   */
  async submit(
    auth: AuthContext,
    attemptId: string,
  ): Promise<{ attemptId: string; result: ParticipantResult | null }> {
    const { attempt, profile } = await this.guestLock.run(auth, async (tx) => {
      const attempt = await this.attemptForSubject(auth, attemptId, tx);

      const profile = await (async () => {
        const rows = await tx.$queryRaw<{ status: string }[]>`
          SELECT status::text AS status FROM clinical.assessment_attempt WHERE id = ${attempt.id}::uuid FOR UPDATE
        `;
        if (!rows[0]) throw ProblemError.notFound("attempt");
        // Idempotent: an already submitted attempt keeps its stored profile and is not re-evaluated.
        if (rows[0].status === "submitted") return null;
        this.assertOpen(rows[0].status);

        const items = this.itemsOf(attempt.version, attempt.sex);
        const responses = await tx.assessmentResponse.findMany({
          where: { attemptId: attempt.id },
          select: { itemKey: true },
        });
        const missing = missingItemKeys(
          items,
          responses.map((row) => row.itemKey),
        );
        if (missing.length > 0) throw ProblemError.attemptIncomplete(missing);

        const stored = await this.results.computeAndStoreIn(tx, attempt, auth.accountId);
        await this.persistPlanItems(tx, attempt.id, stored);
        await tx.assessmentAttempt.update({
          where: { id: attempt.id },
          data: { status: "submitted", completedAt: new Date() },
        });
        await this.audit.record("attempt.submitted", {
          tx,
          accountId: auth.accountId,
          target: attempt.id,
          // Ids and a counter: the audit trail carries no clinical content beyond the version id.
          metadata: { version: attempt.assessmentVersionId },
        });
        return stored;
      })();

      return { attempt, profile };
    });

    // Only a caller with a verified email at the time of this call gets the result (D37): the
    // guest's submit returns nothing clinical, first time or repeat.
    if (!auth.emailVerified) return { attemptId: attempt.id, result: null };

    const stored =
      profile ?? (await this.prisma.caseProfile.findUnique({ where: { attemptId: attempt.id } }));
    if (!stored) {
      throw new Error(`attempt ${attempt.id} is submitted without a stored profile`);
    }
    return { attemptId: attempt.id, result: await this.results.participantResult(attempt, stored) };
  }

  /**
   * The gate choices a start made now would accept (contract 0.8.0-draft `ParticipantAudience`),
   * verbatim from the active version's `audience` block (D34). Reads nothing about the caller.
   */
  async audience(): Promise<Schemas["ParticipantAudience"]> {
    const version = await this.versions.active();
    const audience = (version.payload as unknown as AssessmentVersionData).audience;
    const sexLabels = audience?.sexLabels ?? {};
    const ageBandLabels = audience?.ageBandLabels ?? {};
    // Gate wording is plain text, served exactly as the version holds it (D34): trimming is only
    // the blank check. Publication and participants-mode readiness both refuse a version with a
    // gap here (`participantServingIssues`), so reaching one is a broken invariant, not a 4xx.
    const text = (what: string, value: unknown): string => {
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`version ${version.id}: audience ${what} has no text`);
      }
      return value;
    };
    const choice = (value: string, label: unknown) => ({ value, label: text(value, label) });
    return {
      assessmentVersionId: version.id,
      ageQuestion: text("ageQuestion", audience?.ageQuestion),
      sexQuestion: text("sexQuestion", audience?.sexQuestion),
      ageBands: (audience?.ageBands ?? []).map((band) => choice(band, ageBandLabels[band])),
      sex: (audience?.sex ?? []).map((code) => choice(code, sexLabels[code])),
      under18: { value: "under-18" as const, label: text(UNDER_18, audience?.under18Label) },
    };
  }

  /**
   * One of the caller's own attempts, as a participant result (contract 0.8.0-draft): 404 for
   * anything not the caller's own (same as an unknown id), 409 ATTEMPT_NOT_SUBMITTED for an own
   * attempt without a result. Built like the current result, with the live pathway state.
   */
  async attemptResult(auth: AuthContext, attemptId: string): Promise<ParticipantResult> {
    const attempt = await this.attemptForSubject(auth, attemptId);
    if (attempt.status !== "submitted") throw ProblemError.attemptNotSubmitted();
    return this.results.participantResult(attempt);
  }

  /** The latest submitted attempt of the caller, projected for a participant (404 when none). */
  async currentResult(auth: AuthContext): Promise<ParticipantResult> {
    const attempt = await this.latestSubmitted(auth);
    if (!attempt) throw ProblemError.notFound("submitted attempt");
    return this.results.participantResult(attempt);
  }

  // ------------------------------------------------------------------ reassessment

  /**
   * Starts a reassessment: a new attempt pinned to the version published now, linked to the previous
   * submitted one, carrying over the gate values. Allowed while REFERRAL_ACTIVE (data-model §5): it
   * is evaluated and stored, and its result carries the referral instead of a plan.
   *
   * v0 enforces no interval. When a version states a numeric `reassessmentMinDays`, a start inside
   * it is refused with 409 `REASSESSMENT_TOO_EARLY`.
   */
  async reassess(auth: AuthContext): Promise<AssessmentAttemptDetail> {
    return this.guestLock.run(auth, async (tx) => {
      const previous = await this.latestSubmitted(auth, tx);
      if (!previous) throw ProblemError.notFound("submitted attempt");

      const version = await this.versions.activeIn(tx);
      const data = version.payload as unknown as AssessmentVersionData;
      const minDays = data.reassessmentMinDays;
      if (typeof minDays === "number" && Number.isFinite(minDays) && minDays > 0) {
        const earliest = new Date(
          (previous.completedAt?.getTime() ?? Date.now()) + minDays * 86_400_000,
        );
        if (Date.now() < earliest.getTime()) {
          throw ProblemError.conflict(
            "reassessment interval has not passed",
            "REASSESSMENT_TOO_EARLY",
          );
        }
      }

      // Build the pinned item list before writing anything, exactly as `start` does: the version
      // published now is the one this attempt will read forever, so if it cannot produce a
      // questionnaire the request must fail without leaving a saved reassessment behind (review
      // finding). The gate values carried over are what the wording is resolved for.
      const items = this.itemsOf(version, previous.sex);

      const attempt = await tx.assessmentAttempt.create({
        data: {
          subjectId: auth.subjectId,
          assessmentVersionId: version.id,
          isMock: false,
          // Carried over, never taken from the request: the person's gate answers do not change.
          sex: previous.sex,
          ageBand: previous.ageBand,
          previousAttemptId: previous.id,
        },
        include: { version: true },
      });
      await this.audit.record("attempt.started", {
        tx,
        accountId: auth.accountId,
        target: attempt.id,
        metadata: {
          version: attempt.assessmentVersionId,
          participant: true,
          reassessment: true,
          previousAttemptId: previous.id,
        },
      });

      return this.toDetail(attempt, items);
    });
  }

  // ------------------------------------------------------------------ helpers

  /**
   * An attempt the caller may act on. Anything else — another subject's attempt, a mock attempt
   * (reviewers' cases never leak onto the participant surface), an unknown or malformed id — is the
   * same 404, so an id cannot be probed for existence.
   */
  private async attemptForSubject(
    auth: AuthContext,
    attemptId: string,
    query: QueryClient = this.prisma,
  ): Promise<AttemptWithVersion> {
    if (!UUID.test(attemptId)) throw ProblemError.notFound("attempt");
    const attempt = await query.assessmentAttempt.findFirst({
      where: { id: attemptId, subjectId: auth.subjectId, isMock: false },
      include: { version: true },
    });
    if (!attempt) throw ProblemError.notFound("attempt");
    return attempt;
  }

  /**
   * Answers may only change while the attempt is open. A submitted attempt says so with its own
   * code (`ATTEMPT_SUBMITTED`); a closed, non-submitted attempt (`abandoned`) answers the contract's
   * `ATTEMPT_CLOSED` — both operations that touch the attempt refuse with it.
   */
  private assertOpen(status: string): void {
    if (status === "submitted") throw ProblemError.attemptSubmitted();
    if (status !== "in_progress") throw ProblemError.attemptClosed();
  }

  private async latestSubmitted(
    auth: AuthContext,
    query: QueryClient = this.prisma,
  ): Promise<AttemptWithVersion | null> {
    return query.assessmentAttempt.findFirst({
      where: { subjectId: auth.subjectId, isMock: false, status: "submitted" },
      orderBy: [{ completedAt: "desc" }, { startedAt: "desc" }],
      include: { version: true },
    });
  }

  /**
   * The pinned version's item list, resolved for the attempt's `sex`.
   *
   * `buildQuestionnaire` refuses a document it cannot turn into questions; that is a version defect,
   * not a client error (publication validates the same document), so it answers 500 with the reason
   * instead of a problem code the contract does not define for this surface.
   */
  private itemsOf(
    version: VersionRef | AssessmentVersion,
    sex: string | null,
  ): QuestionnaireItem[] {
    const payload = version.payload as unknown as AssessmentVersionData;
    try {
      return buildQuestionnaire(payload, sex ?? undefined);
    } catch (e) {
      if (e instanceof QuestionnaireError) {
        throw new ProblemError({
          type: "about:blank",
          title: "version cannot produce a questionnaire",
          status: 500,
          detail: `${version.id}: ${e.message}`,
        });
      }
      throw e;
    }
  }

  private toDetail(
    attempt: AssessmentAttempt,
    items: QuestionnaireItem[],
    answeredItems?: number,
  ): AssessmentAttemptDetail {
    return {
      attemptId: attempt.id,
      assessmentVersionId: attempt.assessmentVersionId,
      status: attempt.status as AssessmentAttemptDetail["status"],
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.completedAt ? attempt.completedAt.toISOString() : null,
      previousAttemptId: attempt.previousAttemptId ?? null,
      answeredItems: answeredItems ?? 0,
      totalItems: items.length,
      isMock: attempt.isMock,
    };
  }

  /**
   * The request's answer list. Only its shape is checked here — an `answers` field that is not a
   * list is a malformed request (400, like every other boundary in this API); the values inside it
   * are validated against the pinned version's items and refused as a batch with 422.
   */
  private readAnswers(body: unknown): SubmittedAnswer[] {
    const answers = (body as { answers?: unknown } | null)?.answers;
    if (!Array.isArray(answers)) {
      throw ProblemError.badRequest("answers must be a list of {itemKey, value}");
    }
    return answers.map((entry) => {
      const candidate = (entry ?? {}) as { itemKey?: unknown; value?: unknown };
      return {
        itemKey: typeof candidate.itemKey === "string" ? candidate.itemKey : "",
        value: candidate.value,
      };
    });
  }

  /**
   * Persists the assembled plan so its items have a status from the moment the result exists
   * (ARENA-005 "PlanItem statuses are persisted"). Only source, phase and position are stored: the
   * wording belongs to the pinned version and is read back from it.
   */
  private async persistPlanItems(
    tx: Prisma.TransactionClient,
    attemptId: string,
    profile: { payload: unknown },
  ): Promise<void> {
    const plan = (
      profile.payload as { plan?: { phase: number; items: { source: string }[] }[] | null }
    ).plan;
    if (!plan?.length) return;
    const rows = plan.flatMap((phase) =>
      phase.items.map((item, index) => ({
        attemptId,
        phase: phase.phase,
        itemIndex: index,
        source: item.source,
      })),
    );
    if (rows.length === 0) return;
    await tx.planItem.createMany({ data: rows, skipDuplicates: true });
  }
}

/**
 * The engine's question as the contract's `AttemptItem`: adds the `itemType` every reviewable item
 * carries and picks the variant the schema requires for the kind (scale → `scale`, choice →
 * `options`), so a field the contract forbids on one variant cannot leak in from the other.
 */
function toContractItem(item: QuestionnaireItem): AttemptItem {
  const base = {
    itemKey: item.itemKey,
    itemType: "item" as const,
    section: item.section,
    text: item.text,
    required: item.required,
  };
  if (item.kind === "scale") {
    return { ...base, kind: "scale", scale: item.scale ?? { min: 0, max: 0 } };
  }
  return { ...base, kind: item.kind, options: item.options ?? [] };
}
