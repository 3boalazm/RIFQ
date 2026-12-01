/**
 * Shared API contract surface for web, mobile and the API itself.
 * Types are generated from `contracts/openapi/masaha-v0.yaml`; never hand-edit `generated/schema.d.ts`.
 */
import type { paths, components } from "./generated/schema.js";

export type { paths, components };
export type Schemas = components["schemas"];

export type Health = Schemas["Health"];
export type Role = Schemas["Role"];
export type Permission = Schemas["Permission"];
export type Me = Schemas["Me"];
export type ConsentText = Schemas["ConsentText"];
export type InviteSummary = Schemas["InviteSummary"];
export type MockCase = Schemas["MockCase"];
export type Attempt = Schemas["Attempt"];
export type ItemType = Schemas["ItemType"];
export type MatchedRule = Schemas["MatchedRule"];
export type PlanPhase = Schemas["PlanPhase"];
export type Referral = Schemas["Referral"];
export type CaseResult = Schemas["CaseResult"];
export type ReviewComment = Schemas["ReviewComment"];
export type ReviewTarget = Schemas["ReviewTarget"];
export type ReviewTargets = Schemas["ReviewTargets"];
export type Problem = Schemas["Problem"];
export type AssessmentAttemptDetail = Schemas["AssessmentAttemptDetail"];
export type AssessmentAttemptStatus = Schemas["AssessmentAttemptStatus"];
export type AttemptItem = Schemas["AttemptItem"];
export type AttemptItems = Schemas["AttemptItems"];
export type AnsweredItem = Schemas["AnsweredItem"];
export type AnswerKind = Schemas["AnswerKind"];
export type AnswerValue = Schemas["AnswerValue"];
export type ParticipantResult = Schemas["ParticipantResult"];
export type SubmissionReceived = Schemas["SubmissionReceived"];
export type EmailVerificationPending = Schemas["EmailVerificationPending"];
export type TrackingOptions = Schemas["TrackingOptions"];
export type TrackingSettings = Schemas["TrackingSettings"];
export type CheckIn = Schemas["CheckIn"];
export type CheckInList = Schemas["CheckInList"];
export type Lapse = Schemas["Lapse"];
export type LapseList = Schemas["LapseList"];
export type LapseRecorded = Schemas["LapseRecorded"];
export type StreakSummary = Schemas["StreakSummary"];
export type Insights = Schemas["Insights"];
export type Reminder = Schemas["Reminder"];
export type ReminderList = Schemas["ReminderList"];
export type ReminderSettings = Schemas["ReminderSettings"];
export type TherapistReport = Schemas["TherapistReport"];
export type ReportShare = Schemas["ReportShare"];
export type ReportShareCreated = Schemas["ReportShareCreated"];
export type ReportShareList = Schemas["ReportShareList"];
export type ReportShareInput = Schemas["ReportShareInput"];
export type SharedReport = Schemas["SharedReport"];
export type PathwayState = CaseResult["pathwayState"];
export type ApprovalStatus = MatchedRule["approvalStatus"];
/**
 * The machine-readable reasons the frozen contract names (Problem.code in
 * `contracts/openapi/masaha-v0.yaml`). Every one of them is already in the spec, so listing them is
 * conformance, not a contract change; `(string & {})` stays because the spec leaves the field open to
 * new codes between versions.
 */
export type ProblemCode =
  | "PATHWAY_REFERRAL_ACTIVE"
  | "INVITE_EXPIRED"
  | "PERMISSION_DENIED"
  | "CONSENT_VERSION_STALE"
  | "PUBLISH_BLOCKED"
  | "APPROVAL_STALE"
  | "VERSION_CHANGED"
  | "VERSION_NOT_DRAFT"
  | "PARTICIPANT_SURFACE_DISABLED"
  | "PARTICIPANT_ONLY"
  | "UNDER_18"
  | "ATTEMPT_SUBMITTED"
  | "ATTEMPT_CLOSED"
  | "ATTEMPT_NOT_SUBMITTED"
  | "AUDIENCE_STALE"
  | "ATTEMPT_INCOMPLETE"
  | "ANSWER_REJECTED"
  | "REASSESSMENT_TOO_EARLY"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "NOT_GUEST"
  | "EMAIL_TAKEN"
  | "NO_PENDING_REGISTRATION"
  | "VERIFICATION_CODE_EXPIRED"
  | "VERIFICATION_CODE_INVALID"
  | "VERIFICATION_LOCKED"
  | "EMAIL_UNAVAILABLE"
  | "TIME_ZONE_REQUIRED"
  | "TIME_ZONE_INVALID"
  | "TIME_ZONE_LOCKED"
  | "TRACKING_OPTIONS_STALE"
  | "TRACKING_KEY_INVALID"
  | "OCCURRED_AT_OUT_OF_RANGE"
  | "RANGE_INVALID"
  | "LAPSE_LOCKED"
  | "CONTENT_VERSION_STALE"
  | "CONTENT_KEY_INVALID"
  | "SEED_VERSION_IMMUTABLE"
  | "SHARE_LIMIT_REACHED"
  | "SHARE_NOT_AVAILABLE"
  | "RATE_LIMITED"
  | "PASSWORD_INCORRECT"
  | "DELETION_UNAVAILABLE"
  | "SERVICE_NOT_READY"
  | (string & {});

export const ROLES: readonly Role[] = ["owner", "reviewer", "clinical_approver", "admin", "user"];
export const PERMISSIONS: readonly Permission[] = [
  "review.comment",
  "content.approve",
  "content.publish",
  "invite.manage",
  "role.grant.clinical",
];

/** Contract version implemented by this package. Keep in sync with the OpenAPI `info.version`. */
export const CONTRACT_VERSION = "0.16.0-draft";

/** Error thrown for any non-2xx API response. Mirrors RFC 9457 problem details. */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem;

  constructor(status: number, problem: Problem) {
    super(problem.title ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
  }

  get code(): ProblemCode | undefined {
    return this.problem.code;
  }

  isProblemCode(code: ProblemCode): boolean {
    return this.problem.code === code;
  }
}

const FALLBACK_PROBLEM = (status: number): Problem => ({
  type: "about:blank",
  title: `HTTP ${status}`,
  status,
});

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    credentials?: "include" | "same-origin" | "omit";
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  headers: { get(n: string): string | null };
}>;

export interface ClientOptions {
  baseUrl: string;
  fetch?: FetchLike;
  /** CSRF token source for mutating requests (double-submit cookie pattern). */
  csrfToken?: () => string | undefined;
}

export const CSRF_HEADER = "x-masaha-csrf";
export const CSRF_COOKIE = "masaha_csrf";

async function toProblem(status: number, res: { text(): Promise<string> }): Promise<Problem> {
  try {
    const body = await res.text();
    if (!body) return FALLBACK_PROBLEM(status);
    const parsed = JSON.parse(body) as Partial<Problem>;
    return {
      type: parsed.type ?? "about:blank",
      title: parsed.title ?? `HTTP ${status}`,
      status: parsed.status ?? status,
      ...(parsed.detail ? { detail: parsed.detail } : {}),
      ...(parsed.code ? { code: parsed.code } : {}),
      // The typed 409/422 bodies name the items they refuse (ATTEMPT_INCOMPLETE, ANSWER_REJECTED):
      // item keys only, never a submitted value. Dropping them left the screen with nothing to mark.
      ...(Array.isArray(parsed.items) &&
      parsed.items.every((item): item is string => typeof item === "string")
        ? { items: parsed.items }
        : {}),
    } as Problem;
  } catch {
    return FALLBACK_PROBLEM(status);
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  body?: unknown;
  signal?: AbortSignal;
}

/** Small typed wrapper over fetch. Browsers send the session cookie; mobile passes a cookie header. */
export function createClient(options: ClientOptions) {
  const doFetch: FetchLike =
    options.fetch ??
    ((input, init) => fetch(input, init as RequestInit) as unknown as ReturnType<FetchLike>);

  async function request<T>(pathname: string, opts: RequestOptions = {}): Promise<T> {
    const method = opts.method ?? "GET";
    const headers: Record<string, string> = { accept: "application/json" };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") {
      const csrf = options.csrfToken?.();
      if (csrf) headers[CSRF_HEADER] = csrf;
    }
    const res = await doFetch(`${options.baseUrl}${pathname}`, {
      method,
      headers,
      credentials: "include",
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw new ApiError(res.status, await toProblem(res.status, res));
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    request,
    health: {
      live: () => request<Health>("/health/live"),
      ready: () => request<Health>("/health/ready"),
    },
    auth: {
      me: () => request<Me>("/me"),
      login: (email: string, password: string) =>
        request<Me>("/auth/login", { method: "POST", body: { email, password } }),
      logout: () => request<void>("/auth/logout", { method: "POST" }),
      invite: (token: string) =>
        request<{ role: Role; expiresAt: string }>(`/invites/${encodeURIComponent(token)}`),
      acceptInvite: (
        token: string,
        body: { name: string; email: string; password: string; phone?: string },
      ) => request<Me>(`/invites/${encodeURIComponent(token)}/accept`, { method: "POST", body }),
    },
    consents: {
      current: () => request<ConsentText[]>("/consents/current"),
      accept: (body: { consentKey: string; textVersion: string; accepted: boolean }) =>
        request<void>("/consents", { method: "POST", body }),
    },
    admin: {
      invites: {
        list: () => request<InviteSummary[]>("/admin/invites"),
        create: (body: { email: string; role: Role; expiresInDays?: number }) =>
          request<{ inviteId: string; inviteUrl: string; expiresAt: string }>("/admin/invites", {
            method: "POST",
            body,
          }),
        revoke: (inviteId: string) =>
          request<void>(`/admin/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" }),
      },
    },
    review: {
      mockCases: () => request<MockCase[]>("/review/mock-cases"),
      startAttempt: (caseId: string) =>
        request<Attempt>(`/review/mock-cases/${encodeURIComponent(caseId)}/attempts`, {
          method: "POST",
        }),
      result: (attemptId: string, signal?: AbortSignal) =>
        request<CaseResult>(`/attempts/${encodeURIComponent(attemptId)}/result`, { signal }),
      targets: (attemptId: string) =>
        request<ReviewTargets>(`/attempts/${encodeURIComponent(attemptId)}/review-targets`),
      comments: {
        list: (
          query: { attemptId?: string; itemKey?: string; assessmentVersionId?: string } = {},
        ) => {
          const qs = new URLSearchParams();
          for (const [k, v] of Object.entries(query)) if (v) qs.set(k, v);
          const suffix = qs.toString() ? `?${qs.toString()}` : "";
          return request<ReviewComment[]>(`/review/comments${suffix}`);
        },
        create: (body: { attemptId: string; itemType: ItemType; itemKey: string; body: string }) =>
          request<ReviewComment>("/review/comments", { method: "POST", body }),
      },
    },
  };
}

export type MasahaClient = ReturnType<typeof createClient>;

/** True when the caller holds a permission. Permissions are never implied by roles. */
export function hasPermission(
  me: Pick<Me, "permissions"> | null | undefined,
  p: Permission,
): boolean {
  return Boolean(me?.permissions?.includes(p));
}
