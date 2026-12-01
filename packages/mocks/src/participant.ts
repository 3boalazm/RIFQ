/**
 * The participant self-assessment surface of the mock API (contract 005, 0.8.0-draft).
 *
 * Every rule the contract states for the 005 block is reproduced here, because the participant
 * screens are reviewed against this mock and a mock that is more forgiving than the server teaches
 * the UI a shape the API does not have (GPT review of #17, finding 3). In particular:
 *
 *  - the gates run in the contract's order: 401 → 403 PARTICIPANT_SURFACE_DISABLED →
 *    403 PARTICIPANT_ONLY (staff account) → 409 CONSENT_VERSION_STALE (privacy notice) → the body;
 *  - an attempt is only visible to the participant that started it (404, never 403);
 *  - answers are validated as a whole batch and refused with 422 `ANSWER_REJECTED` + `items`;
 *  - submit is idempotent and its RESPONSE is built from the LIVE pathway state, so an attempt
 *    submitted after the referral fired returns the referral and `plan: null`;
 *  - a referral is one-way for the participant's own subject, and a reassessment does not reset it;
 *  - the result is participant-shaped: never `rawMatchedRules`, and the referral variant carries
 *    none of the profile fields (`additionalProperties: false` in `ParticipantResult`);
 *  - D36 (0.8.0-draft): the gate is the server's `GET /assessment/audience`, a start carries the
 *    `assessmentVersionId` that gate came from (409 `AUDIENCE_STALE` writes nothing), the
 *    self-guided result carries its `labels` verbatim from the pinned version, one attempt's result
 *    is readable back for the comparison (`404`/`409 ATTEMPT_NOT_SUBMITTED`), and every 2xx is
 *    `Cache-Control: no-store`.
 *
 * The clinical text is never written here: item text, option labels, stage names, rule titles,
 * advice and referral texts all come from the pinned version payload through the engine.
 */
import { delay, http, HttpResponse, type RequestHandler } from "msw";
import {
  buildQuestionnaire,
  evaluate,
  isAnswerValue,
  missingItemKeys,
  rejectedAnswerKeys,
  resolveWording,
  STAFF_ROLES,
  toAssessmentAnswers,
  type AssessmentVersionData,
  type QuestionnaireItem,
} from "@masaha/assessment";
import type {
  AnswerValue,
  AnsweredItem,
  AssessmentAttemptDetail,
  AttemptItem,
  AttemptItems,
  MatchedRule,
  ParticipantResult,
  Schemas,
  Problem,
  Referral,
} from "@masaha/contracts";

/** Engine output for one attempt, stored when the attempt is submitted. */
type Evaluation = ReturnType<typeof evaluate>;

export interface MockParticipantAttempt {
  /** Opaque owner subject id; ownership follows the authenticated mock actor. */
  subjectId: string;
  attemptId: string;
  assessmentVersionId: string;
  status: "in_progress" | "submitted" | "abandoned";
  startedAt: string;
  submittedAt: string | null;
  previousAttemptId: string | null;
  ageBand: string;
  sex: string;
  answers: Map<string, AnswerValue>;
  evaluation?: Evaluation;
}

export interface ParticipantMockContext {
  baseUrl: string;
  /** Per-response latency in ms (0 in tests). */
  latency: number;
  /** The mock stands in for a `review` publish-mode server: every participant call is refused. */
  surfaceDisabled?: boolean;
  /** Mock-only scenario: attempts are closed (abandoned) right after they start. */
  closedAttempts?: boolean;
  /**
   * Mock-only scenario: the privacy notice gains a new text version after this many attempts have
   * started, so the participant is re-prompted mid-flow (D35: "a new text version re-opens the gate").
   * 0 disables it.
   */
  rotateNoticeAfterAttempts?: number;
  /** No session → null. `pendingConsents` is the caller's own list, computed by the mock session. */
  actor: () => {
    accountId: string;
    roles: string[];
    pendingConsents: string[];
    guest: boolean;
    emailVerified: boolean;
  } | null;
  /** The pinned payload of one version (the active one by default). */
  document: (versionId?: string) => AssessmentVersionData;
  activeVersionId: () => string;
  /** Mock-only: publish a new text version of the participant privacy notice. */
  rotateNotice: () => void;
  /** The double-submit CSRF check the rest of the mock applies to mutating requests. */
  csrfValid: (request: Request) => boolean;
  /** Called after every state change so the browser mock can keep the store across reloads. */
  persist?: () => void;
}

const problem = (status: number, title: string, code?: string, items?: string[]): Problem => ({
  type: "about:blank",
  title,
  status,
  ...(code ? { code } : {}),
  ...(items ? { items } : {}),
});

const problemResponse = (status: number, title: string, code?: string, items?: string[]) =>
  HttpResponse.json(problem(status, title, code, items), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

/**
 * Contract 0.8.0-draft (D36): participant data is never cached by an HTTP cache. `msw/node` and the
 * browser worker both keep the header, so the web's own "do not cache" assertions see the server's
 * answer rather than the mock's convenience.
 */
const NO_STORE = { "cache-control": "no-store" } as const;

/** `AttemptItem` exactly as the API shapes it: the fields of the variant its `kind` requires. */
export function toContractItem(item: QuestionnaireItem): AttemptItem {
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

/** Flat score map, matching the API's `scores` (dimensions, `impact.<domain>`, totals). */
export function scoresOf(profile: Record<string, unknown>): Record<string, number> {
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

const toRule = (rule: Evaluation["rawMatchedRules"][number]): MatchedRule => ({
  ruleId: rule.ruleId,
  title: rule.title,
  advice: rule.advice,
  reason: rule.reason,
  activatesReferral: rule.activatesReferral,
  approvalStatus: rule.approvalStatus,
});

/**
 * The gate a participant sees (contract 0.8.0-draft `ParticipantAudience`), verbatim from the
 * version a start made now would pin.
 *
 * Same rules as the API: a blank question or label is a broken version, not a 4xx — the mock throws
 * so the failure is loud in tests instead of rendering an empty control.
 */
export function audienceOf(
  data: AssessmentVersionData,
  versionId: string,
): Schemas["ParticipantAudience"] {
  const audience = data.audience;
  const text = (what: string, value: unknown): string => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`version ${versionId}: audience ${what} has no text`);
    }
    return value;
  };
  const choice = (value: string, label: unknown) => ({ value, label: text(value, label) });
  return {
    assessmentVersionId: versionId,
    ageQuestion: text("ageQuestion", audience?.ageQuestion),
    sexQuestion: text("sexQuestion", audience?.sexQuestion),
    ageBands: (audience?.ageBands ?? []).map((band) =>
      choice(band, audience?.ageBandLabels?.[band]),
    ),
    sex: (audience?.sex ?? []).map((code) => choice(code, audience?.sexLabels?.[code])),
    under18: { value: "under-18", label: text("under-18", audience?.under18Label) },
  };
}

/**
 * Display wording for a self-guided result (contract 0.8.0-draft `ParticipantResultLabels`),
 * verbatim from the attempt's pinned version: the stage name, the distress source and the title of
 * every score key the version names. The same mapping the API applies in `participantLabels`; a
 * score the version does not name gets no title at all.
 */
export function participantLabelsOf(
  data: AssessmentVersionData,
  result: { stage: number; distressSource?: string; scores: Record<string, number> },
  sex: string,
): { stage: string; distressSource?: string; scores: Record<string, string> } {
  const text = (value: unknown): string =>
    typeof value === "string" ? value : value ? resolveWording(value as never, sex) : "";
  const named = data.stages as unknown as Record<string, unknown[]> | undefined;
  const stage = text(named?.[String(result.stage)]?.[1]);
  if (!stage) {
    throw new Error(`stage ${String(result.stage)} has no name in its pinned version`);
  }
  const titles = new Map<string, string>();
  for (const dimension of data.severity?.dimensions ?? []) {
    const title = text(dimension.title);
    if (title) titles.set(dimension.key, title);
  }
  for (const domain of data.impact?.domains ?? []) {
    const title = text(domain.title);
    if (title) titles.set(`impact.${domain.key}`, title);
  }
  const scores: Record<string, string> = {};
  for (const key of Object.keys(result.scores ?? {})) {
    const title = titles.get(key);
    if (title) scores[key] = title;
  }
  const distress = result.distressSource
    ? text(
        (data.distressSource as unknown as Record<string, unknown> | undefined)?.[
          result.distressSource
        ],
      )
    : "";
  return { stage, ...(distress ? { distressSource: distress } : {}), scores };
}

/**
 * The participant's view of one attempt: `ParticipantResult`'s two variants, discriminated by the
 * LIVE pathway state. `rawMatchedRules` is never included (contract 005).
 */
export function participantResultFor(
  attempt: MockParticipantAttempt,
  store: ParticipantStore,
  document: (versionId?: string) => AssessmentVersionData,
): ParticipantResult {
  const evaluation = attempt.evaluation;
  if (!evaluation) throw new Error("participantResultFor: attempt was never submitted");

  const pathway = store.pathways[attempt.subjectId];
  // A subject-level referral changes every submitted result for that subject, including attempts
  // submitted before activation. The activating attempt is retained as a fallback during restore.
  if (pathway || !evaluation.plan) {
    const referral = pathway?.referral ?? evaluation.referral;
    if (!referral) throw new Error("participantResultFor: referral pathway has no activation");
    return {
      attemptId: attempt.attemptId,
      assessmentVersionId: attempt.assessmentVersionId,
      pathwayState: "REFERRAL_ACTIVE",
      plan: null,
      referral,
      matchedRules:
        pathway?.referralRules ??
        evaluation.rawMatchedRules
          .filter((rule) => evaluation.referralRuleIds.includes(rule.ruleId))
          .map(toRule),
      approvalStatus: "experimental",
    };
  }

  const scores = scoresOf(evaluation.profile as unknown as Record<string, unknown>);
  const distressSource = evaluation.profile.path as "moral" | "mixed" | "dys" | "none";
  return {
    attemptId: attempt.attemptId,
    assessmentVersionId: attempt.assessmentVersionId,
    stage: evaluation.profile.stage as 1 | 2 | 3,
    scores,
    // D36: the wording of the coded fields, from the attempt's own pinned version.
    labels: participantLabelsOf(
      document(attempt.assessmentVersionId),
      { stage: evaluation.profile.stage, distressSource, scores },
      attempt.sex,
    ),
    ladder: evaluation.profile.ladder,
    distressSource,
    pathwayState: "SELF_GUIDED",
    matchedRules: evaluation.rawMatchedRules.map(toRule),
    plan: evaluation.plan,
    referral: null,
    approvalStatus: "experimental",
  };
}

const countProgress = (
  items: { status: Schemas["PlanItemStatus"] }[],
): Schemas["PlanProgress"] => ({
  total: items.length,
  done: items.filter((item) => item.status === "done").length,
  skipped: items.filter((item) => item.status === "skipped").length,
  pending: items.filter((item) => item.status === "pending").length,
});

/**
 * The current plan with statuses (getCurrentPlan, 0.16.0-draft): the same phases, order and wording
 * as `plan` in the self-guided result of the same attempt, plus `itemIndex`, `status` and
 * `updatedAt`. Never an item `source`: it can name a rule.
 */
export function participantPlanFor(
  attempt: MockParticipantAttempt,
  store: ParticipantStore,
): Schemas["ParticipantPlan"] {
  const plan = attempt.evaluation?.plan;
  if (!plan || !attempt.submittedAt) throw new Error("participantPlanFor: attempt has no plan");
  const saved = store.planStatuses?.[attempt.attemptId] ?? {};
  const phases = plan.map((phase) => {
    const items = phase.items.map((item, itemIndex) => {
      const row = saved[`${phase.phase}:${itemIndex}`];
      return {
        phase: phase.phase,
        itemIndex,
        text: item.text,
        status: row?.status ?? ("pending" as const),
        updatedAt: row?.updatedAt ?? attempt.submittedAt!,
      };
    });
    return { phase: phase.phase, title: phase.title, items, progress: countProgress(items) };
  });
  return {
    attemptId: attempt.attemptId,
    assessmentVersionId: attempt.assessmentVersionId,
    submittedAt: attempt.submittedAt,
    approvalStatus: "experimental",
    phases,
    progress: countProgress(phases.flatMap((phase) => phase.items)),
  };
}

export interface MockSubjectPathway {
  activatingAttemptId: string;
  assessmentVersionId: string;
  activatedAt: string;
  referral: Referral;
  referralRules: MatchedRule[];
}

/** One plan item's status, keyed `${phase}:${itemIndex}` under its attempt (0.16.0-draft). */
export type MockPlanStatuses = Record<
  string,
  { status: Schemas["PlanItemStatus"]; updatedAt: string }
>;

export interface ParticipantStore {
  attempts: MockParticipantAttempt[];
  /** Plan item statuses by attempt id. Absent rows are `pending` since the submit. */
  planStatuses?: Record<string, MockPlanStatuses>;
  /** Subject-scoped, one-way activations; storage keeps only the chosen attempt and rule IDs. */
  pathways: Record<string, MockSubjectPathway>;
  nextAttempt: number;
}

export function createParticipantStore(): ParticipantStore {
  return { attempts: [], pathways: {}, nextAttempt: 0, planStatuses: {} };
}

/**
 * The store as JSON, so the browser mock keeps a participant's attempt across a page reload.
 *
 * A reload is part of the flow the ticket tests ("resume after reload"), and a real server never
 * forgets an attempt because a tab was refreshed. Evaluations are not stored: they are recomputed
 * from the saved answers, which is exactly what the server's stored profile plus the pinned version
 * do. `msw/node` has no `sessionStorage`, so the tests keep their per-test state as before.
 */
/**
 * `persistPathwayFor` decides whose referral CHOICE may be written to browser storage. Only a
 * verified participant's (a guest's result is gated, D37, and the activating attempt plus rule ids
 * would reveal an urgent referral before verification). A subject left out is rebuilt on reload by
 * replaying its own attempts, which is exact for a single subject: its first activation stands.
 */
export function serializeParticipantStore(
  store: ParticipantStore,
  persistPathwayFor: (subjectId: string) => boolean = () => false,
): unknown {
  return {
    nextAttempt: store.nextAttempt,
    // Statuses only (three words and a time): never an item text, which stays in the version.
    planStatuses: store.planStatuses ?? {},
    // Results, labels and referral text are deliberately memory-only (D37). The mock persists
    // answers/attempt metadata to simulate server storage across reloads, then derives results again.
    attempts: store.attempts.map((attempt) => ({
      ...attempt,
      answers: [...attempt.answers.entries()],
      evaluation: undefined,
    })),
    // Store only the activation choice; all explanatory copy is re-derived from the pinned version.
    pathways: Object.fromEntries(
      Object.entries(store.pathways)
        .filter(([subjectId]) => persistPathwayFor(subjectId))
        .map(([subjectId, pathway]) => [
          subjectId,
          { attemptId: pathway.activatingAttemptId, ruleIds: pathway.referral.ruleIds },
        ]),
    ),
  };
}

export function hydrateParticipantStore(
  raw: unknown,
  document: (versionId?: string) => AssessmentVersionData,
): ParticipantStore | null {
  const parsed = raw as {
    nextAttempt?: number;
    attempts?: (Omit<MockParticipantAttempt, "answers"> & {
      subjectId?: string;
      answers?: [string, AnswerValue][];
    })[];
    pathways?: Record<string, { attemptId: string; ruleIds: string[] }>;
    planStatuses?: Record<string, MockPlanStatuses>;
  } | null;
  if (!parsed || !Array.isArray(parsed.attempts)) return null;
  const store = createParticipantStore();
  store.planStatuses = parsed.planStatuses ?? {};
  store.nextAttempt = parsed.nextAttempt ?? parsed.attempts.length;
  // Never restore result/pathway copy from web storage; reconstruct it from mock answers.
  store.attempts = parsed.attempts.map((attempt) => {
    const answers = new Map<string, AnswerValue>(attempt.answers ?? []);
    const restored: MockParticipantAttempt = {
      ...attempt,
      subjectId: attempt.subjectId ?? "mock-participant",
      answers,
    };
    if (restored.status === "submitted") {
      const version = document(restored.assessmentVersionId);
      const items = buildQuestionnaire(version, restored.sex);
      restored.evaluation = evaluate(version, toAssessmentAnswers(items, answers, restored.sex));
    }
    return restored;
  });
  if (parsed.pathways) {
    for (const [subjectId, activation] of Object.entries(parsed.pathways)) {
      const attempt = store.attempts.find(
        (candidate) =>
          candidate.attemptId === activation.attemptId && candidate.subjectId === subjectId,
      );
      const evaluation = attempt?.evaluation;
      if (!attempt || !evaluation?.referralActivated || !evaluation.referral) continue;
      const ruleIds = activation.ruleIds.filter((id) => evaluation.referralRuleIds.includes(id));
      store.pathways[subjectId] = {
        activatingAttemptId: attempt.attemptId,
        assessmentVersionId: attempt.assessmentVersionId,
        activatedAt: attempt.submittedAt ?? attempt.startedAt,
        referral: { ...evaluation.referral, ruleIds },
        referralRules: evaluation.rawMatchedRules
          .filter((rule) => ruleIds.includes(rule.ruleId))
          .map(toRule),
      };
    }
  }
  // Subjects whose choice was not persisted (guests, D37; or pre-choice records): replay their own
  // attempts in order. activateSubjectPathway never overrides a pathway restored above.
  // In SUBMISSION order (not creation order): the first submitted activation is the live one.
  const bySubmission = store.attempts
    .filter((attempt) => attempt.submittedAt)
    .sort((a, b) => Date.parse(a.submittedAt ?? "") - Date.parse(b.submittedAt ?? ""));
  for (const attempt of bySubmission) activateSubjectPathway(store, attempt);
  return store;
}

function activateSubjectPathway(store: ParticipantStore, attempt: MockParticipantAttempt): void {
  const evaluation = attempt.evaluation;
  if (store.pathways[attempt.subjectId] || !evaluation?.referralActivated || !evaluation.referral)
    return;
  store.pathways[attempt.subjectId] = {
    activatingAttemptId: attempt.attemptId,
    assessmentVersionId: attempt.assessmentVersionId,
    activatedAt: attempt.submittedAt ?? attempt.startedAt,
    referral: evaluation.referral,
    referralRules: evaluation.rawMatchedRules
      .filter((rule) => evaluation.referralRuleIds.includes(rule.ruleId))
      .map(toRule),
  };
}

/** Move a guest's attempts and merge their one-way pathway on a successful participant login. */
export function claimGuestParticipantData(
  store: ParticipantStore,
  guestSubjectId: string,
  participantSubjectId: string,
  document: (versionId?: string) => AssessmentVersionData,
): void {
  if (guestSubjectId === participantSubjectId) return;
  for (const attempt of store.attempts) {
    if (attempt.subjectId === guestSubjectId) attempt.subjectId = participantSubjectId;
  }

  const guestPathway = store.pathways[guestSubjectId];
  const participantPathway = store.pathways[participantSubjectId];
  if (guestPathway && !participantPathway) {
    store.pathways[participantSubjectId] = guestPathway;
  } else if (guestPathway && participantPathway) {
    const isUrgent = (pathway: MockSubjectPathway) => {
      const urgentRules = new Set(document(pathway.assessmentVersionId).pathway?.urgentRules ?? []);
      return pathway.referral.ruleIds.some((ruleId) => urgentRules.has(ruleId));
    };
    const guestUrgent = isUrgent(guestPathway);
    const participantUrgent = isUrgent(participantPathway);
    const winner =
      guestUrgent !== participantUrgent
        ? guestUrgent
          ? guestPathway
          : participantPathway
        : Date.parse(guestPathway.activatedAt) !== Date.parse(participantPathway.activatedAt)
          ? Date.parse(guestPathway.activatedAt) < Date.parse(participantPathway.activatedAt)
            ? guestPathway
            : participantPathway
          : guestPathway.activatingAttemptId.localeCompare(
                participantPathway.activatingAttemptId,
              ) <= 0
            ? guestPathway
            : participantPathway;
    store.pathways[participantSubjectId] = winner;
  }
  delete store.pathways[guestSubjectId];
}

export function createParticipantHandlers(
  ctx: ParticipantMockContext,
  store: ParticipantStore = createParticipantStore(),
): RequestHandler[] {
  const { baseUrl } = ctx;
  const pause = () => (ctx.latency > 0 ? delay(ctx.latency) : Promise.resolve());

  /** The contract's gate order for every operation in the 005 block. */
  const gate = (request: Request): Response | undefined => {
    if (request.method !== "GET" && !ctx.csrfValid(request))
      return problemResponse(403, "csrf token missing");
    const actor = ctx.actor();
    if (!actor) return problemResponse(401, "no session", "PERMISSION_DENIED");
    // A review-mode server never serves the participant path, before reading anything.
    if (ctx.surfaceDisabled)
      return problemResponse(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED");
    if (actor.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role)))
      return problemResponse(403, "staff account", "PARTICIPANT_ONLY");
    if (actor.pendingConsents.length > 0)
      return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
    return undefined;
  };

  const itemsOf = (attempt: MockParticipantAttempt): QuestionnaireItem[] =>
    buildQuestionnaire(ctx.document(attempt.assessmentVersionId), attempt.sex);

  const detail = (attempt: MockParticipantAttempt): AssessmentAttemptDetail => ({
    attemptId: attempt.attemptId,
    assessmentVersionId: attempt.assessmentVersionId,
    status: attempt.status,
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt,
    previousAttemptId: attempt.previousAttemptId,
    answeredItems: attempt.answers.size,
    totalItems: itemsOf(attempt).length,
    isMock: false,
  });

  const itemsBody = (attempt: MockParticipantAttempt): AttemptItems => {
    const items = itemsOf(attempt);
    const answers: AnsweredItem[] = items
      .filter((item) => attempt.answers.has(item.itemKey))
      .map((item) => ({ itemKey: item.itemKey, value: attempt.answers.get(item.itemKey)! }));
    return {
      attemptId: attempt.attemptId,
      assessmentVersionId: attempt.assessmentVersionId,
      items: items.map(toContractItem),
      answers,
      missingItemKeys: missingItemKeys(items, attempt.answers.keys()),
    };
  };

  /** An unknown id and another subject's attempt are the same answer. */
  const own = (attemptId: string): MockParticipantAttempt | undefined => {
    const subjectId = ctx.actor()?.accountId;
    return store.attempts.find(
      (attempt) => attempt.attemptId === attemptId && attempt.subjectId === subjectId,
    );
  };

  /** The subject's most recently submitted attempt (greatest submittedAt, ties by attempt id). */
  const currentAttempt = (subjectId: string): MockParticipantAttempt | undefined =>
    store.attempts
      .filter(
        (attempt) =>
          attempt.subjectId === subjectId &&
          attempt.status === "submitted" &&
          attempt.submittedAt &&
          attempt.evaluation,
      )
      .sort(
        (a, b) =>
          Date.parse(b.submittedAt ?? "") - Date.parse(a.submittedAt ?? "") ||
          b.attemptId.localeCompare(a.attemptId),
      )[0];

  const submittedResponse = (attempt: MockParticipantAttempt) => {
    if (ctx.actor()?.emailVerified) {
      return HttpResponse.json(participantResultFor(attempt, store, ctx.document), {
        headers: NO_STORE,
      });
    }
    return HttpResponse.json(
      { attemptId: attempt.attemptId, status: "submitted", emailVerificationRequired: true },
      { status: 202, headers: NO_STORE },
    );
  };

  const startAttempt = (
    versionId: string,
    body: { ageBand: string; sex: string },
    previousAttemptId: string | null,
  ): MockParticipantAttempt => ({
    subjectId: ctx.actor()!.accountId,
    attemptId: `participant-attempt-${++store.nextAttempt}`,
    assessmentVersionId: versionId,
    status: ctx.closedAttempts ? "abandoned" : "in_progress",
    startedAt: new Date().toISOString(),
    submittedAt: null,
    previousAttemptId,
    ageBand: body.ageBand,
    sex: body.sex,
    answers: new Map(),
  });

  /**
   * The mock's own version of D35's mid-flow re-prompt: once the scenario's attempt count is
   * reached, the privacy notice is published as a new text version (once, so the flow can recover).
   */
  let noticeRotated = false;
  const maybeRotateNotice = () => {
    const after = ctx.rotateNoticeAfterAttempts ?? 0;
    if (!noticeRotated && after > 0 && store.attempts.length >= after) {
      noticeRotated = true;
      ctx.rotateNotice();
    }
  };

  return [
    /** The gate the participant renders: values and labels, from the version a start now pins. */
    http.get(`${baseUrl}/assessment/audience`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      return HttpResponse.json(audienceOf(ctx.document(), ctx.activeVersionId()), {
        headers: NO_STORE,
      });
    }),

    http.post(`${baseUrl}/assessment/attempts`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      const body = (await request.json().catch(() => ({}))) as {
        assessmentVersionId?: unknown;
        ageBand?: unknown;
        sex?: unknown;
      };
      // Contract 0.8.0-draft check order: under-18 (nothing stored) → AUDIENCE_STALE → 422.
      if (typeof body.ageBand === "string" && body.ageBand.trim().toLowerCase() === "under-18") {
        return problemResponse(403, "under 18", "UNDER_18");
      }
      const versionId = ctx.activeVersionId();
      if (typeof body.assessmentVersionId !== "string" || !body.assessmentVersionId.trim()) {
        return problemResponse(
          422,
          "assessmentVersionId is required: send the one getParticipantAudience returned",
        );
      }
      // D36: the start is bound to the gate the participant saw; a publish in between writes nothing.
      if (body.assessmentVersionId.trim() !== versionId) {
        return problemResponse(409, "audience stale", "AUDIENCE_STALE");
      }
      const version = ctx.document(versionId);
      const ageBands = version.audience?.ageBands ?? [];
      const sexes = version.audience?.sex ?? [];
      const ageBand = typeof body.ageBand === "string" ? body.ageBand.trim() : "";
      const sex = typeof body.sex === "string" ? body.sex.trim() : "";
      if (!ageBands.includes(ageBand)) {
        return problemResponse(
          422,
          `ageBand must be one of the pinned version's audience.ageBands (${ageBands.join(", ")})`,
        );
      }
      if (!sexes.includes(sex)) {
        return problemResponse(
          422,
          `sex must be one of the pinned version's audience.sex values (${sexes.join(", ")})`,
        );
      }
      const attempt = startAttempt(versionId, { ageBand, sex }, null);
      store.attempts.push(attempt);
      maybeRotateNotice();
      ctx.persist?.();
      return HttpResponse.json(detail(attempt), { status: 201, headers: NO_STORE });
    }),

    http.get(`${baseUrl}/assessment/attempts`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      // Most recent first, scoped to the current subject (contract `listSelfAssessmentAttempts`).
      const subjectId = ctx.actor()!.accountId;
      return HttpResponse.json(
        store.attempts
          .filter((attempt) => attempt.subjectId === subjectId)
          .reverse()
          .map(detail),
        { headers: NO_STORE },
      );
    }),

    http.get(`${baseUrl}/assessment/attempts/:attemptId/items`, async ({ request, params }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      const attempt = own(String(params.attemptId));
      if (!attempt) return problemResponse(404, "attempt");
      return HttpResponse.json(itemsBody(attempt), { headers: NO_STORE });
    }),

    http.put(`${baseUrl}/assessment/attempts/:attemptId/items`, async ({ request, params }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      const attempt = own(String(params.attemptId));
      if (!attempt) return problemResponse(404, "attempt");
      if (attempt.status === "submitted")
        return problemResponse(409, "attempt already submitted", "ATTEMPT_SUBMITTED");
      if (attempt.status === "abandoned")
        return problemResponse(409, "attempt closed", "ATTEMPT_CLOSED");
      const body = (await request.json().catch(() => ({}))) as { answers?: unknown };
      if (!Array.isArray(body.answers)) {
        return problemResponse(400, "answers must be a list of {itemKey, value}");
      }
      const answers = body.answers.map((entry, index) => {
        const candidate = (entry ?? {}) as { itemKey?: unknown; value?: unknown };
        // An entry with no usable key cannot be named by key; its position names it, exactly as the
        // API does (`answers[<index>]`), so the client can point at the row it sent.
        return {
          itemKey:
            typeof candidate.itemKey === "string" && candidate.itemKey
              ? candidate.itemKey
              : `answers[${index}]`,
          value: candidate.value,
        };
      });
      // The whole batch is refused, and `items` lists every rejected key (contract 005).
      const rejected = rejectedAnswerKeys(itemsOf(attempt), answers);
      if (rejected.length > 0) {
        return problemResponse(422, "answers rejected", "ANSWER_REJECTED", rejected);
      }
      for (const answer of answers)
        attempt.answers.set(answer.itemKey, answer.value as AnswerValue);
      maybeRotateNotice();
      ctx.persist?.();
      return HttpResponse.json(itemsBody(attempt), { headers: NO_STORE });
    }),

    http.post(`${baseUrl}/assessment/attempts/:attemptId/submit`, async ({ request, params }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      const attempt = own(String(params.attemptId));
      if (!attempt) return problemResponse(404, "attempt");
      if (attempt.status === "abandoned")
        return problemResponse(409, "attempt closed", "ATTEMPT_CLOSED");
      if (attempt.status === "submitted") {
        // Idempotent, and the response follows the LIVE pathway state (contract 005).
        return submittedResponse(attempt);
      }
      const items = itemsOf(attempt);
      const missing = missingItemKeys(items, attempt.answers.keys());
      if (missing.length > 0) {
        return problemResponse(409, "attempt incomplete", "ATTEMPT_INCOMPLETE", missing);
      }
      const version = ctx.document(attempt.assessmentVersionId);
      const evaluation = evaluate(
        version,
        toAssessmentAnswers(items, attempt.answers, attempt.sex),
      );
      attempt.evaluation = evaluation;
      attempt.status = "submitted";
      attempt.submittedAt = new Date().toISOString();
      // Referral activation is permanent for this attempt's subject, never for the shared mock store.
      activateSubjectPathway(store, attempt);
      ctx.persist?.();
      return submittedResponse(attempt);
    }),

    /**
     * One of the caller's own attempts, for the comparison (contract 0.8.0-draft). 404 for anything
     * that is not the caller's own (same answer as an unknown id), 409 when it has no result yet,
     * and the LIVE pathway state — so an earlier attempt turns into the referral variant once the
     * referral is active.
     */
    http.get(`${baseUrl}/assessment/attempts/:attemptId/result`, async ({ request, params }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      if (!ctx.actor()?.emailVerified)
        return problemResponse(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
      const attempt = own(String(params.attemptId));
      if (!attempt) return problemResponse(404, "attempt");
      if (attempt.status !== "submitted" || !attempt.evaluation) {
        return problemResponse(409, "attempt has no result", "ATTEMPT_NOT_SUBMITTED");
      }
      return HttpResponse.json(participantResultFor(attempt, store, ctx.document), {
        headers: NO_STORE,
      });
    }),

    http.get(`${baseUrl}/assessment/result`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      if (!ctx.actor()?.emailVerified)
        return problemResponse(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
      const subjectId = ctx.actor()!.accountId;
      const latest = [...store.attempts]
        .reverse()
        .find(
          (attempt) =>
            attempt.subjectId === subjectId && attempt.status === "submitted" && attempt.evaluation,
        );
      if (!latest) return problemResponse(404, "no submitted attempt");
      return HttpResponse.json(participantResultFor(latest, store, ctx.document), {
        headers: NO_STORE,
      });
    }),

    /**
     * Recovery-plan progress (0.16.0-draft). Gates in the block's order: the common gate → 403
     * EMAIL_VERIFICATION_REQUIRED → 400 (the write's body) → 404 attempt not the caller's (the
     * write) → 409 PATHWAY_REFERRAL_ACTIVE → 409 PLAN_NOT_CURRENT (the write) → 404.
     */
    http.get(`${baseUrl}/assessment/plan`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      if (!ctx.actor()?.emailVerified)
        return problemResponse(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
      const subjectId = ctx.actor()!.accountId;
      if (store.pathways[subjectId])
        return problemResponse(409, "referral active", "PATHWAY_REFERRAL_ACTIVE");
      const current = currentAttempt(subjectId);
      if (!current) return problemResponse(404, "no submitted attempt");
      if (!current.evaluation?.plan)
        return problemResponse(409, "referral active", "PATHWAY_REFERRAL_ACTIVE");
      return HttpResponse.json(participantPlanFor(current, store), { headers: NO_STORE });
    }),

    http.put(
      `${baseUrl}/assessment/attempts/:attemptId/plan/items/:phase/:itemIndex`,
      async ({ request, params }) => {
        await pause();
        const denied = gate(request);
        if (denied) return denied;
        if (!ctx.actor()?.emailVerified)
          return problemResponse(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        const status = body?.status;
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).some((key) => key !== "status") ||
          (status !== "pending" && status !== "done" && status !== "skipped")
        ) {
          // Fields named, values never echoed.
          return problemResponse(400, "request validation failed", undefined, ["/status"]);
        }
        const attempt = own(String(params.attemptId));
        if (!attempt) return problemResponse(404, "attempt");
        const subjectId = ctx.actor()!.accountId;
        if (store.pathways[subjectId])
          return problemResponse(409, "referral active", "PATHWAY_REFERRAL_ACTIVE");
        const current = currentAttempt(subjectId);
        if (!current || current.attemptId !== attempt.attemptId)
          return problemResponse(409, "plan is not the current one", "PLAN_NOT_CURRENT");
        if (!current.evaluation?.plan)
          return problemResponse(409, "referral active", "PATHWAY_REFERRAL_ACTIVE");
        // A path parameter that is not an integer in range is the same 404 as a missing item.
        const integer = (raw: unknown) =>
          /^(0|[1-9][0-9]?)$/.test(String(raw)) ? Number(raw) : -1;
        const phase = integer(params.phase);
        const itemIndex = integer(params.itemIndex);
        const plan = participantPlanFor(current, store);
        const item = plan.phases
          .find((candidate) => candidate.phase === phase)
          ?.items.find((candidate) => candidate.itemIndex === itemIndex);
        if (!item) return problemResponse(404, "plan item");
        if (item.status !== status) {
          const statuses = (store.planStatuses ??= {});
          (statuses[current.attemptId] ??= {})[`${phase}:${itemIndex}`] = {
            status,
            updatedAt: new Date().toISOString(),
          };
          ctx.persist?.();
        }
        return HttpResponse.json(participantPlanFor(current, store), { headers: NO_STORE });
      },
    ),

    http.post(`${baseUrl}/assessment/reassessments`, async ({ request }) => {
      await pause();
      const denied = gate(request);
      if (denied) return denied;
      const subjectId = ctx.actor()!.accountId;
      const previous = [...store.attempts]
        .reverse()
        .find((attempt) => attempt.subjectId === subjectId && attempt.status === "submitted");
      if (!previous) return problemResponse(404, "no previous submitted attempt");
      const versionId = ctx.activeVersionId();
      const minDays = ctx.document(versionId).reassessmentMinDays;
      if (typeof minDays === "number" && minDays > 0 && previous.submittedAt) {
        const elapsed = Date.now() - Date.parse(previous.submittedAt);
        if (elapsed < minDays * 86_400_000) {
          return problemResponse(409, "reassessment too early", "REASSESSMENT_TOO_EARLY");
        }
      }
      const attempt = startAttempt(
        versionId,
        { ageBand: previous.ageBand, sex: previous.sex },
        previous.attemptId,
      );
      store.attempts.push(attempt);
      maybeRotateNotice();
      ctx.persist?.();
      return HttpResponse.json(detail(attempt), { status: 201, headers: NO_STORE });
    }),
  ];
}

/** Re-exported for the mock tests: the answer-batch validation the API applies. */
export { isAnswerValue };
