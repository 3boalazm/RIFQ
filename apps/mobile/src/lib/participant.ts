import {
  ApiError,
  CSRF_HEADER,
  type AnsweredItem,
  type AssessmentAttemptDetail,
  type AttemptItems,
  type CheckIn,
  type EmailVerificationPending,
  type Me,
  type ParticipantResult,
  type Problem,
  type Schemas,
  type StreakSummary,
  type SubmissionReceived,
  type TrackingOptions,
  type TrackingSettings,
} from "@masaha/contracts";
import { API_BASE_URL, csrfToken, withSession } from "./api";

/**
 * The participant operations of the contract, over the app's own session transport (`withSession`:
 * the cookie session, the epoch guard that drops a response for a previous account, the 401 and
 * stale-consent handling). Same behaviour as the web's `participantApi`.
 *
 * The requests are sent here rather than through the shared client's `request` because the screens
 * need what that client drops from a refusal: the `items` a 409 ATTEMPT_INCOMPLETE / 422
 * ANSWER_REJECTED names, `attemptsLeft` of a wrong verification code, and `Retry-After`.
 *
 * Nothing is cached and nothing is written to the device: every screen reads from the API again.
 */
export type ParticipantAudience = Schemas["ParticipantAudience"];
export type LabelledChoice = Schemas["LabelledChoice"];
export type EmergencyTools = Schemas["EmergencyTools"];
export type EmergencyTool = Schemas["EmergencyTool"];
export type Breathing = NonNullable<Schemas["EmergencyBreathingTool"]["breathing"]>;
export type ParticipantPreferences = Schemas["ParticipantPreferences"];
export type EmergencyUseInput = Schemas["EmergencyUseInput"];
export type CheckInInput = Schemas["CheckInInput"];

/** A refusal with everything the API said about it. */
export class ParticipantRequestError extends ApiError {
  /** Seconds from `Retry-After`, when the server sent a usable one. */
  readonly retryAfter: number | null;
  /** `attemptsLeft` of 422 VERIFICATION_CODE_INVALID. */
  readonly attemptsLeft: number | null;

  constructor(
    status: number,
    problem: Problem,
    retryAfter: number | null,
    attemptsLeft: number | null,
  ) {
    super(status, problem);
    this.name = "ParticipantRequestError";
    this.retryAfter = retryAfter;
    this.attemptsLeft = attemptsLeft;
  }
}

function problemFrom(
  status: number,
  body: string,
): { problem: Problem; attemptsLeft: number | null } {
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = body ? JSON.parse(body) : null;
    if (value && typeof value === "object") parsed = value as Record<string, unknown>;
  } catch {
    // Not a problem document: only the status is known.
  }
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const items = Array.isArray(parsed.items)
    ? parsed.items.filter((item): item is string => typeof item === "string")
    : undefined;
  const detail = text(parsed.detail);
  const code = text(parsed.code);
  return {
    problem: {
      type: text(parsed.type) ?? "about:blank",
      title: text(parsed.title) ?? `HTTP ${status}`,
      status,
      ...(detail ? { detail } : {}),
      ...(code ? { code } : {}),
      ...(items ? { items } : {}),
    },
    attemptsLeft: typeof parsed.attemptsLeft === "number" ? parsed.attemptsLeft : null,
  };
}

async function send<T>(
  pathname: string,
  options: { method?: "GET" | "POST" | "PUT"; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") {
    const csrf = csrfToken();
    if (csrf) headers[CSRF_HEADER] = csrf;
  }
  const response = await withSession(`${API_BASE_URL}${pathname}`, {
    method,
    headers,
    credentials: "include",
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const body = await response.text();
  if (!response.ok) {
    const { problem, attemptsLeft } = problemFrom(response.status, body);
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new ParticipantRequestError(
      response.status,
      problem,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      attemptsLeft,
    );
  }
  return (body ? JSON.parse(body) : undefined) as T;
}

const attemptPath = (attemptId: string) => `/assessment/attempts/${encodeURIComponent(attemptId)}`;

export const participantApi = {
  /** Idempotently creates a guest session (D37): 201 with a new session, 200 when one exists. */
  startGuestSession: () => send<Me>("/auth/participant/guest", { method: "POST" }),
  register: (body: Schemas["ParticipantRegistration"]) =>
    send<EmailVerificationPending>("/auth/participant/register", { method: "POST", body }),
  /** Completes the registration; the response rotates the session. */
  verify: (code: string) =>
    send<Me>("/auth/participant/verify", { method: "POST", body: { code } }),
  resend: () => send<EmailVerificationPending>("/auth/participant/resend", { method: "POST" }),

  /** The gate: choices and wording from the version a start made now would pin. */
  audience: () => send<ParticipantAudience>("/assessment/audience"),
  start: (body: { assessmentVersionId: string; ageBand: string; sex: string }) =>
    send<AssessmentAttemptDetail>("/assessment/attempts", { method: "POST", body }),
  attempts: () => send<AssessmentAttemptDetail[]>("/assessment/attempts"),
  items: (attemptId: string) => send<AttemptItems>(`${attemptPath(attemptId)}/items`),
  saveAnswers: (attemptId: string, answers: AnsweredItem[]) =>
    send<AttemptItems>(`${attemptPath(attemptId)}/items`, { method: "PUT", body: { answers } }),
  submit: (attemptId: string) =>
    send<ParticipantResult | SubmissionReceived>(`${attemptPath(attemptId)}/submit`, {
      method: "POST",
    }),
  /** The latest submitted attempt's result (404 when there is none). */
  result: () => send<ParticipantResult>("/assessment/result"),
  reassess: () => send<AssessmentAttemptDetail>("/assessment/reassessments", { method: "POST" }),

  trackingSettings: () => send<TrackingSettings>("/tracking/settings"),
  saveTimeZone: (timeZone: string) =>
    send<TrackingSettings>("/tracking/settings", { method: "PUT", body: { timeZone } }),
  trackingOptions: () => send<TrackingOptions>("/tracking/options"),
  streak: () => send<StreakSummary>("/tracking/streak"),
  recordCheckIn: (body: CheckInInput) =>
    send<CheckIn>("/tracking/check-ins", { method: "POST", body }),

  emergencyTools: () => send<EmergencyTools>("/emergency/tools"),
  preferences: () => send<ParticipantPreferences>("/participant/preferences"),
  savePreference: (faith: string) =>
    send<ParticipantPreferences>("/participant/preferences", { method: "PUT", body: { faith } }),
  /** Tool key, craving and times only: no operation carries the personal reminder's text. */
  recordEmergencyUse: (body: EmergencyUseInput) =>
    send<Schemas["EmergencyUse"]>("/emergency/uses", { method: "POST", body }),
};

/** Preserve the HTTP status for screen states; never display arbitrary exception text. */
export function requestProblem(error: unknown): Problem {
  return error instanceof ApiError
    ? { ...error.problem, status: error.status }
    : { type: "about:blank", status: 500, title: "" };
}

/** `items` on a problem body (the typed 409/422 shapes), never trusted beyond strings. */
export function problemItems(problem: Problem): string[] {
  return (problem.items ?? []).filter((item): item is string => typeof item === "string");
}

/**
 * The participant state a problem leads to, or null for "show the problem". Read by `code`, never
 * by the HTTP status alone, in the server's own order (same table as the web).
 *
 * `consent` needs no navigation here: the transport has already raised the consent gate, and the
 * participant layout sends the user to the notice.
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

/** The participant's own unfinished attempt, or undefined. */
export function inProgressAttempt(
  attempts: AssessmentAttemptDetail[],
): AssessmentAttemptDetail | undefined {
  return attempts.find((attempt) => attempt.status === "in_progress");
}

export function attemptRoute(attemptId: string): string {
  return `/participant/attempt/${encodeURIComponent(attemptId)}`;
}
