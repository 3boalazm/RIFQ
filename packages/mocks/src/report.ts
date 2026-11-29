import { http, HttpResponse, type RequestHandler } from "msw";
import type { AssessmentVersionData } from "@masaha/assessment";
import type { ReportShare, ReportShareCreated, TherapistReport } from "@masaha/contracts";
import { participantLabelsOf } from "./participant.js";
import { localDate, streakCounters, type AccountTracking } from "./tracking.js";

/**
 * The therapist report and its sharing on the mock (ARENA-011, contract 0.14.0-draft, D48): the same
 * gates, codes and shapes as the API, computed from the mock's in-memory stores. Nothing is written
 * to browser storage: share grants live in memory, as SHA-256 hashes of their tokens.
 *
 * Shared reads take no session: the actor, cookies and CSRF header are never consulted. Order as the
 * API: 403 surface → 429 for the client → body → 400 schema → uniform 404 → 429 for a usable grant.
 * The browser has no client address, so the "address" limit counts every shared read of this page.
 */
const NO_STORE = { "cache-control": "no-store" } as const;
const SHARED_HEADERS = { ...NO_STORE, "referrer-policy": "no-referrer" } as const;
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 28;
const HISTORY_LIMIT = 12;
const MAX_ACTIVE = 5;
const LIFETIMES = [1, 7, 14, 30];
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MOCK_ADDRESS_LIMIT = { windowMs: 10 * 60_000, max: 30 };
export const MOCK_GRANT_LIMIT = { windowMs: DAY_MS, max: 200 };

const problem = (
  status: number,
  title: string,
  code?: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = NO_STORE,
) =>
  HttpResponse.json(
    { type: "about:blank", title, status, ...(code ? { code } : {}), ...extra },
    { status, headers: { ...headers, "content-type": "application/problem+json" } },
  );
const ok = (body: unknown, status = 200, headers: Record<string, string> = NO_STORE) =>
  HttpResponse.json(body as never, { status, headers });
const invalid = (fields: string[], headers?: Record<string, string>) =>
  problem(
    400,
    "request validation failed",
    undefined,
    { detail: `invalid: ${fields.join(", ")}` },
    headers,
  );
const notAvailable = () =>
  problem(
    404,
    "share link not available",
    "SHARE_NOT_AVAILABLE",
    { detail: "This link is not available." },
    SHARED_HEADERS,
  );
const limited = (seconds: number) =>
  problem(
    429,
    "too many requests",
    "RATE_LIMITED",
    { detail: "Try again after the Retry-After interval." },
    {
      ...SHARED_HEADERS,
      "retry-after": String(Math.max(1, Math.ceil(seconds))),
    },
  );

/** A minimal one-page PDF: the mock has no renderer, the real one is the API's. */
export const MOCK_REPORT_PDF =
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n";

export interface MockReportAttempt {
  submittedAt: string;
  assessmentVersionId: string;
  stage: number;
  distressSource?: string;
  scores: Record<string, number>;
  sex: string;
}

export interface MockExerciseSession {
  versionId: string;
  exerciseKey: string;
  endedAt: string;
  localDate: string;
  completedSteps: number;
}

interface Grant {
  shareId: string;
  accountId: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  accessCount: number;
  lastAccessedAt: number | null;
}

export interface ReportStore {
  grants: Grant[];
  hits: Map<string, { count: number; resetAt: number }>;
}

export function createReportStore(): ReportStore {
  return { grants: [], hits: new Map() };
}

export interface ReportMockContext {
  baseUrl: string;
  latency: number;
  surfaceDisabled?: boolean;
  actor: () => {
    accountId: string;
    roles: string[];
    pendingConsents: string[];
    guest: boolean;
    emailVerified: boolean;
  } | null;
  /** Advances whenever the session is replaced or revoked (see handlers.ts). */
  sessionGeneration?: () => number;
  csrfValid: (request: Request) => boolean;
  document: (versionId?: string) => AssessmentVersionData;
  activeVersionId: () => string;
  /** The account's submitted attempts (any order), its live referral state, tracking and sessions. */
  data: (accountId: string) => {
    attempts: MockReportAttempt[];
    referral: boolean;
    tracking: AccountTracking | null;
    sessions: MockExerciseSession[];
  };
  /** Whether a participant account with this id still exists (a deleted owner → 404). */
  accountExists?: (accountId: string) => boolean;
  now?: () => number;
}

const STAFF = ["owner", "admin", "clinical_approver", "reviewer"];

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createReportHandlers(store: ReportStore, ctx: ReportMockContext): RequestHandler[] {
  const { baseUrl } = ctx;
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const pause = () =>
    ctx.latency > 0 ? new Promise<void>((r) => setTimeout(r, ctx.latency)) : Promise.resolve();
  const take = (key: string, limit: { windowMs: number; max: number }) => {
    const at = now();
    const entry = store.hits.get(key);
    if (!entry || entry.resetAt <= at) {
      store.hits.set(key, { count: 1, resetAt: at + limit.windowMs });
      return true;
    }
    if (entry.count >= limit.max) return false;
    entry.count += 1;
    return true;
  };

  /** 401 → CSRF on writes → 403 surface / staff / guest → 409 consent (when asked). */
  const gate = (
    request: Request,
    consent: boolean,
  ): { accountId: string } | { denied: Response } => {
    const actor = ctx.actor();
    if (!actor) return { denied: problem(401, "no session") };
    if (request.method !== "GET" && !ctx.csrfValid(request))
      return { denied: problem(403, "csrf token missing", "PERMISSION_DENIED") };
    if (ctx.surfaceDisabled)
      return {
        denied: problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED"),
      };
    if (actor.roles.some((role) => STAFF.includes(role)))
      return { denied: problem(403, "staff account", "PARTICIPANT_ONLY") };
    if (!actor.emailVerified)
      return { denied: problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED") };
    if (consent && actor.pendingConsents.length > 0)
      return { denied: problem(409, "consents pending", "CONSENT_VERSION_STALE") };
    return { accountId: actor.accountId };
  };

  /** The session a request started in, checked again after every await before a write (#43). */
  const binding = () => ({
    accountId: ctx.actor()?.accountId ?? null,
    generation: ctx.sessionGeneration?.() ?? 0,
  });
  const stillBound = (bound: { accountId: string | null; generation: number }, accountId: string) =>
    bound.accountId === accountId &&
    (ctx.sessionGeneration?.() ?? 0) === bound.generation &&
    ctx.actor()?.accountId === accountId;

  const shareOut = (grant: Grant): ReportShare => ({
    shareId: grant.shareId,
    scope: "report",
    createdAt: new Date(grant.createdAt).toISOString(),
    expiresAt: new Date(grant.expiresAt).toISOString(),
    revokedAt: grant.revokedAt === null ? null : new Date(grant.revokedAt).toISOString(),
    accessCount: grant.accessCount,
    lastAccessedAt:
      grant.lastAccessedAt === null ? null : new Date(grant.lastAccessedAt).toISOString(),
  });

  const report = (accountId: string) => buildMockReport(ctx, accountId, now());

  /** Shared reads: the token's grant, or the uniform 404 / the grant 429 as a Response. */
  const resolveShared = async (token: string): Promise<{ grant: Grant } | { denied: Response }> => {
    const hash = await sha256Hex(token);
    const grant = store.grants.find((g) => g.tokenHash === hash);
    if (!grant || (ctx.accountExists && !ctx.accountExists(grant.accountId)))
      return { denied: notAvailable() };
    if (grant.revokedAt !== null || grant.expiresAt <= now()) return { denied: notAvailable() };
    if (!take(`grant:${grant.shareId}`, MOCK_GRANT_LIMIT))
      return { denied: limited(MOCK_GRANT_LIMIT.windowMs / 1000) };
    grant.accessCount += 1;
    grant.lastAccessedAt = now();
    return { grant };
  };

  const sharedRead =
    (pdf: boolean) =>
    async ({ request }: { request: Request }) => {
      await pause();
      if (ctx.surfaceDisabled)
        return problem(
          403,
          "participant surface disabled",
          "PARTICIPANT_SURFACE_DISABLED",
          {},
          SHARED_HEADERS,
        );
      if (!take("address", MOCK_ADDRESS_LIMIT)) return limited(MOCK_ADDRESS_LIMIT.windowMs / 1000);
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return problem(
          400,
          "request validation failed",
          undefined,
          { detail: "The request body is not valid JSON or not an object." },
          SHARED_HEADERS,
        );
      }
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some((k) => k !== "token")
      )
        return invalid(["/"], SHARED_HEADERS);
      const token = (body as { token?: unknown }).token;
      if (typeof token !== "string" || !TOKEN.test(token))
        return invalid(["/token"], SHARED_HEADERS);
      const resolved = await resolveShared(token);
      if ("denied" in resolved) return resolved.denied;
      if (pdf) {
        return new HttpResponse(MOCK_REPORT_PDF, {
          status: 200,
          headers: {
            ...SHARED_HEADERS,
            "content-type": "application/pdf",
            "content-disposition": 'attachment; filename="report.pdf"',
          },
        });
      }
      return ok(
        {
          expiresAt: new Date(resolved.grant.expiresAt).toISOString(),
          report: report(resolved.grant.accountId),
        },
        200,
        SHARED_HEADERS,
      );
    };

  return [
    http.get(`${baseUrl}/participant/report`, async ({ request }) => {
      await pause();
      const g = gate(request, true);
      if ("denied" in g) return g.denied;
      return ok(report(g.accountId));
    }),

    http.get(`${baseUrl}/participant/report/pdf`, async ({ request }) => {
      await pause();
      const g = gate(request, true);
      if ("denied" in g) return g.denied;
      return new HttpResponse(MOCK_REPORT_PDF, {
        status: 200,
        headers: {
          ...NO_STORE,
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="report.pdf"',
        },
      });
    }),

    http.get(`${baseUrl}/participant/report/shares`, async ({ request }) => {
      await pause();
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      const mine = store.grants
        .filter((grant) => grant.accountId === g.accountId)
        .sort((a, b) => b.createdAt - a.createdAt);
      return ok({ shares: mine.map(shareOut) });
    }),

    http.post(`${baseUrl}/participant/report/shares`, async ({ request }) => {
      const bound = binding();
      await pause();
      const value = (await request.json().catch(() => null)) as unknown;
      const g = gate(request, true);
      if ("denied" in g) return g.denied;
      if (bound.accountId !== g.accountId)
        return problem(401, "the session that sent this request has ended");
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).some((k) => k !== "expiresInDays")
      )
        return invalid(["/"]);
      const days = (value as { expiresInDays?: unknown }).expiresInDays;
      if (typeof days !== "number" || !LIFETIMES.includes(days)) return invalid(["/expiresInDays"]);
      const token = newToken();
      const tokenHash = await sha256Hex(token);
      // Re-checked after the await: a request held across a sign-out writes nothing.
      if (!stillBound(bound, g.accountId))
        return problem(401, "the session that sent this request has ended");
      const at = now();
      const active = store.grants.filter(
        (grant) =>
          grant.accountId === g.accountId && grant.revokedAt === null && grant.expiresAt > at,
      );
      if (active.length >= MAX_ACTIVE)
        return problem(409, "too many active share links", "SHARE_LIMIT_REACHED");
      const grant: Grant = {
        shareId: crypto.randomUUID(),
        accountId: g.accountId,
        tokenHash,
        createdAt: at,
        expiresAt: at + days * DAY_MS,
        revokedAt: null,
        accessCount: 0,
        lastAccessedAt: null,
      };
      store.grants.push(grant);
      const created: ReportShareCreated = {
        ...shareOut(grant),
        revokedAt: null,
        accessCount: 0,
        lastAccessedAt: null,
        token,
      };
      return ok(created, 201, { ...NO_STORE, "referrer-policy": "no-referrer" });
    }),

    http.delete(`${baseUrl}/participant/report/shares/:shareId`, async ({ request, params }) => {
      const bound = binding();
      await pause();
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      if (!stillBound(bound, g.accountId))
        return problem(401, "the session that sent this request has ended");
      const shareId = String(params.shareId);
      const grant = UUID.test(shareId)
        ? store.grants.find((x) => x.shareId === shareId && x.accountId === g.accountId)
        : undefined;
      if (!grant) return problem(404, "not found: share");
      grant.revokedAt ??= now();
      return ok(shareOut(grant));
    }),

    http.post(`${baseUrl}/shared/report`, sharedRead(false)),
    http.post(`${baseUrl}/shared/report/pdf`, sharedRead(true)),
  ];
}

// ──────────────────────────────────────────── the report (same rules as the API)

export function buildMockReport(
  ctx: Pick<ReportMockContext, "data" | "document" | "activeVersionId">,
  accountId: string,
  nowMs: number,
): TherapistReport {
  const data = ctx.data(accountId);
  const zone = data.tracking?.settings?.timeZone ?? null;
  const dateIn = (iso: string) => (zone ? localDate(new Date(iso), zone) : iso.slice(0, 10));

  const attempts = [...data.attempts]
    .sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : a.submittedAt > b.submittedAt ? -1 : 0))
    .slice(0, HISTORY_LIMIT)
    .reverse();
  const history = attempts.map((attempt) => {
    const doc = ctx.document(attempt.assessmentVersionId);
    const labels = participantLabelsOf(
      doc,
      { stage: attempt.stage, distressSource: attempt.distressSource, scores: attempt.scores },
      attempt.sex,
    );
    const order = [
      ...(doc.severity?.dimensions ?? []).map((d) => d.key),
      ...(doc.impact?.domains ?? []).map((d) => `impact.${d.key}`),
    ];
    const scores: Record<string, number> = {};
    for (const key of order)
      if (labels.scores[key] && typeof attempt.scores[key] === "number")
        scores[key] = attempt.scores[key]!;
    return {
      submittedOn: dateIn(attempt.submittedAt),
      assessmentVersionId: attempt.assessmentVersionId,
      stage: data.referral ? null : attempt.stage,
      stageLabel: data.referral ? null : labels.stage,
      scores,
      labels: Object.fromEntries(Object.keys(scores).map((key) => [key, labels.scores[key]!])),
    };
  });
  const latest = history[history.length - 1];
  const base = {
    generatedAt: new Date(nowMs).toISOString(),
    experimental: true as const,
    profile: latest
      ? {
          submittedOn: latest.submittedOn,
          assessmentVersionId: latest.assessmentVersionId,
          pathwayState: data.referral ? "REFERRAL_ACTIVE" : "SELF_GUIDED",
          stage: latest.stage,
          stageLabel: latest.stageLabel,
        }
      : null,
    dimensions: latest
      ? Object.keys(latest.scores).map((key) => ({ key, label: latest.labels[key]! }))
      : [],
    scoreHistory: history,
  };
  const settings = data.tracking?.settings ?? null;
  if (!settings) {
    return {
      ...base,
      timeZone: null,
      today: null,
      windowDays: 0,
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
      topTriggers: [],
    } as TherapistReport;
  }
  const today = localDate(new Date(nowMs), settings.timeZone);
  const earliest = new Date(Date.parse(`${today}T00:00:00Z`) - (WINDOW_DAYS - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const start = settings.startedOn > earliest ? settings.startedOn : earliest;
  const windowDays =
    start > today
      ? 0
      : Math.min(
          WINDOW_DAYS,
          (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS + 1,
        );
  const inWindow = (row: { occurredAt: string; localDate: string }) =>
    Date.parse(row.occurredAt) <= nowMs && row.localDate >= start && row.localDate <= today;
  const checkIns = (data.tracking?.checkIns ?? []).filter(inWindow);
  const lapses = (data.tracking?.lapses ?? []).filter(inWindow);
  const mean = (values: number[]) =>
    values.length
      ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10
      : null;

  // Top triggers: mentions, ties by key; title from the active version, else the newest record's.
  const counts = new Map<string, { mentions: number; versionId: string; at: number }>();
  const mention = (key: string, versionId: string, occurredAt: string) => {
    const at = Date.parse(occurredAt);
    const current = counts.get(key);
    if (!current) counts.set(key, { mentions: 1, versionId, at });
    else {
      current.mentions += 1;
      if (at > current.at || (at === current.at && versionId > current.versionId))
        Object.assign(current, { versionId, at });
    }
  };
  for (const lapse of lapses) mention(lapse.triggerKey, lapse.versionId, lapse.occurredAt);
  for (const checkIn of checkIns)
    for (const key of checkIn.triggerKeys) mention(key, checkIn.versionId, checkIn.occurredAt);
  const titleIn = (versionId: string, key: string) =>
    (
      (ctx.document(versionId) as unknown as { triggers?: { key: string; title: string }[] })
        .triggers ?? []
    ).find((t) => t.key === key)?.title;
  const topTriggers = [...counts.entries()]
    .sort((a, b) => b[1].mentions - a[1].mentions || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 3)
    .map(([key, c]) => ({
      key,
      title: titleIn(ctx.activeVersionId(), key) ?? titleIn(c.versionId, key) ?? key,
      mentions: c.mentions,
    }));

  const completed = data.sessions.filter((session) => {
    if (
      Date.parse(session.endedAt) > nowMs ||
      session.localDate < start ||
      session.localDate > today
    )
      return false;
    const exercises =
      (
        ctx.document(session.versionId) as unknown as {
          exercises?: { key: string; steps?: unknown[] }[];
        }
      ).exercises ?? [];
    const steps = exercises.find((e) => e.key === session.exerciseKey)?.steps?.length ?? 0;
    return steps > 0 && session.completedSteps === steps;
  });
  const allLapseDates = (data.tracking?.lapses ?? [])
    .filter((l) => l.localDate >= settings.startedOn && l.localDate <= today)
    .map((l) => l.localDate);

  return {
    ...base,
    timeZone: settings.timeZone,
    today,
    windowDays,
    tracking: {
      checkIns: checkIns.length,
      meanCraving: mean(checkIns.map((c) => c.craving)),
      meanMood: mean(checkIns.map((c) => c.mood)),
      lapses: lapses.length,
      lapseDays: new Set(lapses.map((l) => l.localDate)).size,
      ...streakCounters(settings.startedOn, today, allLapseDates),
    },
    adherence: {
      completedSessions: completed.length,
      activeDays: new Set(completed.map((s) => s.localDate)).size,
    },
    topTriggers,
  } as TherapistReport;
}
