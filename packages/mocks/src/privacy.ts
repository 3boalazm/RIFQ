import { http, HttpResponse, type RequestHandler } from "msw";
import type { components } from "@masaha/contracts";

type DataExport = components["schemas"]["DataExport"];

/**
 * The privacy block on the mock (contract 0.15.1-draft, D50/D51): exportMyData and
 * deleteMyAccount with the API's gates, codes and shapes. Nothing is written to browser storage.
 *
 * Deletion is NOT enabled by default, exactly like every real build until the owner provides the
 * off-host ledger store: the delete answers 503 DELETION_UNAVAILABLE after 400 and before any
 * password check. `?mock=deletion` (mock-only) enables it so the screen's 204 path can be shown:
 * then the password budget (5 wrong in a fixed 15-minute window → 429) and the deletion apply.
 */
const NO_STORE = { "cache-control": "no-store" } as const;
const STAFF = ["owner", "admin", "clinical_approver", "reviewer"];
export const MOCK_EXPORT_LIMIT = { windowMs: 60 * 60_000, max: 10 };
export const MOCK_DELETE_BUDGET = { windowMs: 15 * 60_000, max: 5 };

const problem = (
  status: number,
  title: string,
  code?: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) =>
  HttpResponse.json(
    { type: "about:blank", title, status, ...(code ? { code } : {}), ...extra },
    { status, headers: { ...NO_STORE, ...headers, "content-type": "application/problem+json" } },
  );
const limited = (seconds: number) =>
  problem(
    429,
    "too many requests",
    "RATE_LIMITED",
    { detail: "Try again after the Retry-After interval." },
    { "retry-after": String(Math.max(1, Math.ceil(seconds))) },
  );
const invalid = (fields: string[]) =>
  problem(400, "request validation failed", undefined, { detail: `invalid: ${fields.join(", ")}` });

export interface PrivacyStore {
  exports: Map<string, { count: number; resetAt: number }>;
  failures: Map<string, { count: number; windowStart: number }>;
}

export function createPrivacyStore(): PrivacyStore {
  return { exports: new Map(), failures: new Map() };
}

export interface PrivacyMockContext {
  baseUrl: string;
  latency: number;
  surfaceDisabled?: boolean;
  deletionEnabled?: boolean;
  actor: () => {
    accountId: string;
    roles: string[];
    guest: boolean;
    emailVerified: boolean;
  } | null;
  csrfValid: (request: Request) => boolean;
  /**
   * Advances whenever the session is replaced or revoked, also back into the same account (#43).
   * Unset in unit tests, where the account binding alone applies.
   */
  sessionGeneration?: () => number;
  /** The caller's own records, built by the handler factory from the mock's in-memory stores. */
  exportFor: (accountId: string) => DataExport;
  /** The account's password (registered accounts), for the delete's re-check. */
  passwordOf: (accountId: string) => string | null;
  /** Deletes the account and every record of its subject, and ends the session. */
  deleteAccount: (accountId: string) => void;
  now?: () => number;
}

export function createPrivacyHandlers(
  store: PrivacyStore,
  ctx: PrivacyMockContext,
): RequestHandler[] {
  const { baseUrl } = ctx;
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const pause = () =>
    ctx.latency > 0 ? new Promise<void>((r) => setTimeout(r, ctx.latency)) : Promise.resolve();
  /**
   * The session a request started in, taken before anything is awaited. After every await the
   * account AND the session generation must be unchanged: a request from an ended session never
   * exports, charges a password attempt or deletes, even after the same user signs back in.
   */
  const binding = () => ({
    accountId: ctx.actor()?.accountId ?? null,
    generation: ctx.sessionGeneration?.() ?? 0,
  });
  const stillBound = (bound: { accountId: string | null; generation: number }) =>
    bound.accountId !== null &&
    (ctx.sessionGeneration?.() ?? 0) === bound.generation &&
    ctx.actor()?.accountId === bound.accountId;

  return [
    http.get(`${baseUrl}/participant/data-export`, async () => {
      const bound = binding();
      await pause();
      const actor = ctx.actor();
      if (!actor || !stillBound(bound)) return problem(401, "no session");
      if (ctx.surfaceDisabled)
        return problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED");
      if (actor.roles.some((role) => STAFF.includes(role)))
        return problem(403, "staff account", "PARTICIPANT_ONLY");
      if (!actor.emailVerified)
        return problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
      const at = now();
      const entry = store.exports.get(actor.accountId);
      if (!entry || entry.resetAt <= at) {
        store.exports.set(actor.accountId, { count: 1, resetAt: at + MOCK_EXPORT_LIMIT.windowMs });
      } else if (entry.count >= MOCK_EXPORT_LIMIT.max) {
        return limited((entry.resetAt - at) / 1000);
      } else {
        entry.count += 1;
      }
      return HttpResponse.json(ctx.exportFor(actor.accountId) as never, {
        headers: { ...NO_STORE, "content-disposition": 'attachment; filename="export.json"' },
      });
    }),

    http.post(`${baseUrl}/participant/account/delete`, async ({ request }) => {
      const bound = binding();
      await pause();
      const actor = ctx.actor();
      if (!actor || !stillBound(bound)) return problem(401, "no session");
      if (!ctx.csrfValid(request)) return problem(403, "csrf token missing", "PERMISSION_DENIED");
      if (ctx.surfaceDisabled)
        return problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED");
      if (actor.roles.some((role) => STAFF.includes(role)))
        return problem(403, "staff account", "PARTICIPANT_ONLY");
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return invalid(["/"]);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return invalid(["/"]);
      const record = body as Record<string, unknown>;
      if (Object.keys(record).some((key) => key !== "confirm" && key !== "password"))
        return invalid(["/"]);
      const fields: string[] = [];
      if (record.confirm !== true) fields.push("/confirm");
      const password = record.password;
      if (!actor.guest) {
        if (typeof password !== "string" || password.length < 1 || password.length > 1024)
          fields.push("/password");
      } else if (password !== undefined) {
        fields.push("/password");
      }
      if (fields.length > 0) return invalid(fields);
      // Not enabled (every real build until the owner's off-host store exists): nothing checked.
      if (!ctx.deletionEnabled) {
        return problem(503, "deletion unavailable", "DELETION_UNAVAILABLE", {
          detail: "Nothing was deleted. Try again later.",
        });
      }
      // The session may have changed while the body arrived: act only in the session that sent it.
      if (!stillBound(bound)) return problem(401, "no session");
      if (!actor.guest) {
        const at = now();
        const fail = store.failures.get(actor.accountId);
        const inWindow = fail && at - fail.windowStart < MOCK_DELETE_BUDGET.windowMs;
        const count = inWindow ? fail!.count : 0;
        if (count >= MOCK_DELETE_BUDGET.max) {
          return limited((fail!.windowStart + MOCK_DELETE_BUDGET.windowMs - at) / 1000);
        }
        if (password !== ctx.passwordOf(actor.accountId)) {
          store.failures.set(actor.accountId, {
            count: count + 1,
            windowStart: inWindow ? fail!.windowStart : at,
          });
          return problem(403, "password incorrect", "PASSWORD_INCORRECT");
        }
      }
      store.failures.delete(actor.accountId);
      store.exports.delete(actor.accountId);
      ctx.deleteAccount(actor.accountId);
      return new HttpResponse(null, { status: 204, headers: NO_STORE });
    }),
  ];
}
