import type {
  AnsweredItem,
  AssessmentAttemptDetail,
  AttemptItems,
  Me,
  ParticipantResult,
  Problem,
  Schemas,
} from "@masaha/contracts";
import { api } from "@/lib/api";

/**
 * The participant self-assessment surface (ARENA-005b, contract 005 / 0.8.0-draft, D36).
 *
 * Two things live here and nowhere else:
 *  - the build flag that keeps the participant screens unreachable in the review image
 *    (`NEXT_PUBLIC_PARTICIPANT_SURFACE`, inlined at build time like `NEXT_PUBLIC_API_MODE`). It
 *    defaults to off, so an image that does not pass it cannot serve the surface at all;
 *  - the transport for the participant operationIds. Guest creation is silent on participant routes;
 *    the client never types a question, option, stage name or score title: those come from the API,
 *    resolved from the version the attempt is pinned to (D34, D36).
 *
 * Nothing here caches anything. Every participant response is `Cache-Control: no-store` and no
 * clinical value is written to `localStorage`, `sessionStorage`, IndexedDB or a service-worker cache:
 * the comparison reads the earlier attempt back from the server instead.
 */
export { PARTICIPANT_SURFACE_ENABLED } from "@/lib/participant-flag";

/** The gate the server serves (`GET /assessment/audience`), used exactly as it arrives. */
export type ParticipantAudience = Schemas["ParticipantAudience"];
export type LabelledChoice = Schemas["LabelledChoice"];
export type ParticipantResultLabels = Schemas["ParticipantResultLabels"];

/** Staff roles (contract `Role`): an account holding any of them has no participant path (D35). */
const STAFF_ROLES: readonly string[] = ["owner", "admin", "clinical_approver", "reviewer"];

/** Participants are accounts with no staff role (contract 005 block rules). */
export function isParticipantAccount(me: Me | null | undefined): boolean {
  return Boolean(me) && !(me?.roles ?? []).some((role) => STAFF_ROLES.includes(role));
}

/**
 * `PUT` is the contract's verb for saving answers (005). The shared client's `RequestOptions.method`
 * union still lists only GET/POST/DELETE/PATCH, and that package belongs to the lead, so the verb is
 * stated once here rather than widening a type I do not own.
 */
type RequestOptions = NonNullable<Parameters<typeof api.request>[1]>;
const PUT = "PUT" as unknown as RequestOptions["method"];

/** The eight participant operations, exactly as the contract names them (0.8.0-draft). */
export const participantApi = {
  /** Idempotently creates a guest session when a participant route has no active session. */
  startGuestSession: (): Promise<Me> =>
    api.request<Me>("/auth/participant/guest", { method: "POST" }),
  /** The gate: choices and wording from the version a start made now would pin. */
  audience: (): Promise<ParticipantAudience> =>
    api.request<ParticipantAudience>("/assessment/audience"),
  start: (body: {
    assessmentVersionId: string;
    ageBand: string;
    sex: string;
  }): Promise<AssessmentAttemptDetail> =>
    api.request<AssessmentAttemptDetail>("/assessment/attempts", { method: "POST", body }),
  attempts: (): Promise<AssessmentAttemptDetail[]> =>
    api.request<AssessmentAttemptDetail[]>("/assessment/attempts"),
  items: (attemptId: string): Promise<AttemptItems> =>
    api.request<AttemptItems>(`/assessment/attempts/${encodeURIComponent(attemptId)}/items`),
  saveAnswers: (attemptId: string, answers: AnsweredItem[]): Promise<AttemptItems> =>
    api.request<AttemptItems>(`/assessment/attempts/${encodeURIComponent(attemptId)}/items`, {
      method: PUT,
      body: { answers },
    }),
  submit: (attemptId: string): Promise<ParticipantResult | Schemas["SubmissionReceived"]> =>
    api.request<ParticipantResult | Schemas["SubmissionReceived"]>(
      `/assessment/attempts/${encodeURIComponent(attemptId)}/submit`,
      {
        method: "POST",
      },
    ),
  /** The latest submitted attempt's result (404 when there is none). */
  result: (): Promise<ParticipantResult> => api.request<ParticipantResult>("/assessment/result"),
  /**
   * One of the caller's own attempts, for the comparison (D36). 404 for anything that is not the
   * caller's own, 409 `ATTEMPT_NOT_SUBMITTED` when it has no result yet.
   */
  attemptResult: (attemptId: string): Promise<ParticipantResult> =>
    api.request<ParticipantResult>(`/assessment/attempts/${encodeURIComponent(attemptId)}/result`),
  reassess: (): Promise<AssessmentAttemptDetail> =>
    api.request<AssessmentAttemptDetail>("/assessment/reassessments", { method: "POST" }),
  /** The current plan with each item's status and the counts (0.16.0-draft). */
  plan: (): Promise<Schemas["ParticipantPlan"]> =>
    api.request<Schemas["ParticipantPlan"]>("/assessment/plan"),
  /** Sets one item's status; the answer is the whole plan, which replaces the screen's copy. */
  setPlanItem: (
    attemptId: string,
    phase: number,
    itemIndex: number,
    status: Schemas["PlanItemStatus"],
  ): Promise<Schemas["ParticipantPlan"]> =>
    api.request<Schemas["ParticipantPlan"]>(
      `/assessment/attempts/${encodeURIComponent(attemptId)}/plan/items/${phase}/${itemIndex}`,
      { method: PUT, body: { status } },
    ),
};

/**
 * The participant screen a problem sends the user to, or null for "show the problem".
 *
 * The typed bodies of contract 0.8.0-draft are read by `code`, never by the HTTP status alone:
 * `ATTEMPT_SUBMITTED` goes to the result, `ATTEMPT_CLOSED` offers a new attempt,
 * `CONSENT_VERSION_STALE` goes back to the notice (D35), and `AUDIENCE_STALE` sends the gate back to
 * the audience (D36: nothing was stored, so the participant only has to confirm again).
 *
 * The order is the server's own: the staff refusal is decided before the consent challenge, so a
 * staff account is never sent to a notice it cannot accept.
 */
export type ParticipantHalt =
  | "unavailable"
  | "staff"
  | "under18"
  | "closed"
  | "submitted"
  | "consent"
  /** 409 AUDIENCE_STALE: a version was published after the gate was drawn. Nothing was stored. */
  | "audience"
  | null;

export function participantHalt(problem: Problem | null | undefined): ParticipantHalt {
  if (!problem) return null;
  if (problem.status === 403 && problem.code === "PARTICIPANT_SURFACE_DISABLED")
    return "unavailable";
  if (problem.status === 403 && problem.code === "PARTICIPANT_ONLY") return "staff";
  if (problem.status === 403 && problem.code === "UNDER_18") return "under18";
  if (problem.status === 409 && problem.code === "ATTEMPT_CLOSED") return "closed";
  if (problem.status === 409 && problem.code === "ATTEMPT_SUBMITTED") return "submitted";
  if (problem.status === 409 && problem.code === "CONSENT_VERSION_STALE") return "consent";
  if (problem.status === 409 && problem.code === "AUDIENCE_STALE") return "audience";
  return null;
}

/**
 * Where the consent screen returns to (addendum 1: "sends the user back to that screen and then
 * resumes where they were"). Only a same-origin absolute path is ever produced or accepted.
 */
export function consentsPath(next: string): string {
  return `/consents?next=${encodeURIComponent(next)}`;
}

export function safeNextPath(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  return value;
}

/** The participant's own attempt, or undefined. */
export function inProgressAttempt(
  attempts: AssessmentAttemptDetail[],
): AssessmentAttemptDetail | undefined {
  return attempts.find((attempt) => attempt.status === "in_progress");
}
