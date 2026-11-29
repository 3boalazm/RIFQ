import {
  ApiError,
  CSRF_COOKIE,
  createClient,
  type CaseResult,
  type ConsentText,
  type InviteSummary,
  type ItemType,
  type Me,
  type MockCase,
  type Attempt,
  type ReviewComment,
  type Role,
  type Problem,
  type Permission,
} from "@masaha/contracts";

/**
 * Browser-side API access.
 *
 * The review build talks to the API through the same origin (`/api/*`), so the session cookie stays
 * first-party and CSRF is the plain double-submit pattern the API expects: the readable
 * `masaha_csrf` cookie is echoed in `x-masaha-csrf` on every mutating request.
 *
 * `NEXT_PUBLIC_API_MODE=mock` (default in the review build) routes every call through MSW, so the
 * UI can be reviewed with no server at all; `api` switches to the real NestJS service.
 */
/**
 * The mode this bundle was **built** with (default: mock, the review build). Next inlines
 * `NEXT_PUBLIC_*` at build time, so `NEXT_PUBLIC_API_MODE` set at `next start` has no effect — the
 * layout stamps this on `<html data-api-mode>`, which is what the AT-01 run asserts.
 */
export const API_MODE = (process.env.NEXT_PUBLIC_API_MODE ?? "mock") as "mock" | "api";

export function readCsrfCookie(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${CSRF_COOKIE}=`));
  return match?.slice(CSRF_COOKIE.length + 1);
}

export const api = createClient({
  baseUrl: "/api",
  csrfToken: readCsrfCookie,
});

export interface Session {
  me: Me;
}

export type {
  Attempt,
  CaseResult,
  ConsentText,
  InviteSummary,
  ItemType,
  Me,
  MockCase,
  Permission,
  Problem,
  ReviewComment,
  Role,
};
export { ApiError };

/** The API answers 401 for "no session" and 409 CONSENT_VERSION_STALE for "consents pending". */
export function isSessionExpired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function isConsentGate(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.isProblemCode("CONSENT_VERSION_STALE")
  );
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function problemOf(error: unknown): Problem | null {
  return error instanceof ApiError ? error.problem : null;
}

/** Reviewer-specific flows used by the screens; kept thin so components stay presentational. */
export const reviewApi = {
  async me(): Promise<Me> {
    return api.auth.me();
  },
  async mockCases(): Promise<MockCase[]> {
    return api.review.mockCases();
  },
  async startCase(caseId: string): Promise<Attempt> {
    return api.review.startAttempt(caseId);
  },
  async result(attemptId: string): Promise<CaseResult> {
    return api.review.result(attemptId);
  },
  async myComments(query: { attemptId?: string; itemKey?: string } = {}): Promise<ReviewComment[]> {
    return api.review.comments.list(query);
  },
  async addComment(body: {
    attemptId: string;
    itemType: ItemType;
    itemKey: string;
    body: string;
  }): Promise<ReviewComment> {
    return api.review.comments.create(body);
  },
};

/** Preserve the HTTP status for screen states; don't display arbitrary network exception text. */
export function requestProblem(error: unknown): Problem {
  return error instanceof ApiError
    ? { ...error.problem, status: error.status }
    : { type: "about:blank", status: 500, title: "" };
}
