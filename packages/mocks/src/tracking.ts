/**
 * Mock handlers for daily tracking (ARENA-007, contract 0.10.0-draft /tracking, D5, D40).
 *
 * Same shapes, codes and gate order as the API: 401 → CSRF 403 (mutations) →
 * PARTICIPANT_SURFACE_DISABLED → PARTICIPANT_ONLY → EMAIL_VERIFICATION_REQUIRED →
 * CONSENT_VERSION_STALE. Every response is `no-store`. Records are kept per account in memory only
 * (never in browser storage), as keys — never a title, never free text.
 */
import { http, HttpResponse, type RequestHandler } from "msw";
import type {
  CheckIn,
  Lapse,
  StreakSummary,
  TrackingOptions,
  TrackingSettings,
} from "@masaha/contracts";
import { STAFF_ROLES, type AssessmentVersionData } from "@masaha/assessment";

const NO_STORE = { "cache-control": "no-store" } as const;
const KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const DAY_MS = 86_400_000;

const problem = (status: number, title: string, code?: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title, status, ...(code ? { code } : {}), ...extra },
    { status, headers: { ...NO_STORE, "content-type": "application/problem+json" } },
  );
const ok = (body: unknown, status = 200) => HttpResponse.json(body as never, { status, headers: NO_STORE });
const invalid = (fields: string[]) => problem(400, "request validation failed", undefined, { detail: `invalid: ${fields.join(", ")}` });

export interface StoredCheckIn {
  checkInId: string;
  versionId: string;
  occurredAt: string;
  localDate: string;
  craving: number;
  mood: number;
  triggerKeys: string[];
  /** When the record was created (server time); absent on seeded demo history. */
  recordedAt?: string;
}
export interface StoredLapse {
  lapseId: string;
  versionId: string;
  occurredAt: string;
  localDate: string;
  durationMinutes: number;
  channelKey: string;
  triggerKey: string;
  actionChannelKey: string;
  recordedAt: string;
  deletableUntil: string;
}
export interface AccountTracking {
  settings: { timeZone: string; startedOn: string } | null;
  checkIns: StoredCheckIn[];
  lapses: StoredLapse[];
}
export interface TrackingStore {
  accounts: Record<string, AccountTracking>;
}

export function createTrackingStore(): TrackingStore {
  return { accounts: {} };
}

export interface TrackingMockContext {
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
  activeVersionId: () => string;
  document: (versionId?: string) => AssessmentVersionData;
  csrfValid: (request: Request) => boolean;
  /** Tests move the clock. */
  now?: () => number;
  /**
   * Mock-only, called once when an account's tracking record is first created: the insights e2e
   * scenario plants deterministic rows through it (`?mock=insights`), so the numbers it asserts
   * never depend on the hour the browser runs at.
   */
  onAccountCreated?: (account: AccountTracking) => void;
}

export function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/** A real calendar date: month 1–12, day within that month (2026-02-30 and 2026-13-01 are not). */
function calendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** YYYY-MM-DD naming a real calendar date. */
export function isStrictDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!m && calendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * RFC 3339 date-time: seconds and an explicit offset (Z or ±hh:mm) required, every field in range.
 * Never normalised (Date.parse would roll 2026-02-30 into March).
 */
export function isStrictInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!m || !calendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) return false;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return false;
  if (m[9] !== undefined && (Number(m[9]) > 23 || Number(m[10]) > 59)) return false;
  return !Number.isNaN(Date.parse(value));
}

const dateOnly = (date: string) => Date.parse(`${date}T00:00:00Z`);
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The dual counter over calendar dates (same arithmetic as the API). */
export function streakCounters(startedOn: string, today: string, lapseDates: string[]) {
  const lapsed = new Set(lapseDates);
  let total = 0;
  let run = 0;
  let longest = 0;
  for (let t = dateOnly(startedOn); t <= dateOnly(today); t += DAY_MS) {
    if (lapsed.has(isoDate(t))) run = 0;
    else {
      total += 1;
      run += 1;
      longest = Math.max(longest, run);
    }
  }
  return { currentStreakDays: run, longestStreakDays: longest, totalCleanDays: total };
}

function canonicalZone(input: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(input)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: input }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function createTrackingHandlers(store: TrackingStore, ctx: TrackingMockContext): RequestHandler[] {
  const { baseUrl } = ctx;
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const pause = () => (ctx.latency > 0 ? new Promise<void>((r) => setTimeout(r, ctx.latency)) : Promise.resolve());

  /** The contract's gate order; returns the caller's own tracking record when every gate passes. */
  const gate = (request: Request): { account: AccountTracking } | { denied: Response } => {
    const actor = ctx.actor();
    if (!actor) return { denied: problem(401, "no session") };
    if (request.method !== "GET" && !ctx.csrfValid(request)) return { denied: problem(403, "csrf token missing", "PERMISSION_DENIED") };
    if (ctx.surfaceDisabled) return { denied: problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED") };
    if (actor.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      return { denied: problem(403, "staff account", "PARTICIPANT_ONLY") };
    }
    if (!actor.emailVerified) return { denied: problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED") };
    if (actor.pendingConsents.length > 0) return { denied: problem(409, "consents pending", "CONSENT_VERSION_STALE") };
    if (!store.accounts[actor.accountId]) {
      store.accounts[actor.accountId] = { settings: null, checkIns: [], lapses: [] };
      ctx.onAccountCreated?.(store.accounts[actor.accountId]!);
    }
    return { account: store.accounts[actor.accountId]! };
  };

  const lists = (versionId: string) => {
    const doc = ctx.document(versionId) as unknown as {
      triggers?: { key: string; title: string }[];
      channels?: { key: string; title: string; counterAction: string }[];
    };
    return {
      triggers: new Map((doc.triggers ?? []).map((t) => [t.key, { key: t.key, title: t.title }])),
      channels: new Map((doc.channels ?? []).map((c) => [c.key, { key: c.key, title: c.title, counterAction: c.counterAction }])),
    };
  };

  const checkInOut = (row: StoredCheckIn): CheckIn => {
    const l = lists(row.versionId);
    return {
      checkInId: row.checkInId,
      versionId: row.versionId,
      occurredAt: row.occurredAt,
      localDate: row.localDate,
      craving: row.craving,
      mood: row.mood,
      triggers: row.triggerKeys.map((key) => l.triggers.get(key)!),
      // 0.18.0-draft: removable for 24 h from creation (server time); seeded history has none.
      ...(row.recordedAt
        ? { deletableUntil: new Date(Date.parse(row.recordedAt) + DAY_MS).toISOString() }
        : {}),
    };
  };

  const lapseOut = (row: StoredLapse): Lapse => {
    const l = lists(row.versionId);
    const channel = l.channels.get(row.channelKey)!;
    return {
      lapseId: row.lapseId,
      versionId: row.versionId,
      occurredAt: row.occurredAt,
      localDate: row.localDate,
      durationMinutes: row.durationMinutes,
      channel: { key: channel.key, title: channel.title },
      trigger: l.triggers.get(row.triggerKey)!,
      action: l.channels.get(row.actionChannelKey)!,
      recordedAt: row.recordedAt,
      deletableUntil: row.deletableUntil,
    };
  };

  const streak = (account: AccountTracking): StreakSummary => {
    if (!account.settings) {
      return { timeZone: null, startedOn: null, today: null, currentStreakDays: 0, longestStreakDays: 0, totalCleanDays: 0 };
    }
    const today = localDate(new Date(now()), account.settings.timeZone);
    return {
      ...account.settings,
      today,
      ...streakCounters(account.settings.startedOn, today, account.lapses.map((l) => l.localDate)),
    };
  };

  const range = (request: Request): { from: string; to: string } | null => {
    const url = new URL(request.url);
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    if (!isStrictDate(from) || !isStrictDate(to) || to < from || (dateOnly(to) - dateOnly(from)) / DAY_MS > 91) return null;
    return { from, to };
  };

  const body = async (request: Request, allowed: string[]): Promise<Record<string, unknown> | null> => {
    const value = (await request.json().catch(() => null)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return Object.keys(value).every((k) => allowed.includes(k)) ? (value as Record<string, unknown>) : null;
  };

  const intIn = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

  const outOfWindow = (occurredAt: string, settings: { timeZone: string; startedOn: string }) => {
    const t = Date.parse(occurredAt);
    return t > now() + 5 * 60_000 || t < now() - 7 * DAY_MS || localDate(new Date(t), settings.timeZone) < settings.startedOn;
  };

  const stale = (versionId: string) =>
    versionId !== ctx.activeVersionId()
      ? problem(409, "tracking options are stale", "TRACKING_OPTIONS_STALE", { currentVersionId: ctx.activeVersionId() })
      : null;

  return [
    http.get(`${baseUrl}/tracking/options`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const versionId = ctx.activeVersionId();
      const l = lists(versionId);
      const options: TrackingOptions = {
        versionId,
        approvalStatus: "experimental",
        triggers: [...l.triggers.values()],
        channels: [...l.channels.values()],
      };
      return ok(options);
    }),

    http.get(`${baseUrl}/tracking/settings`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      return ok((g.account.settings ?? { timeZone: null, startedOn: null }) as TrackingSettings);
    }),

    http.put(`${baseUrl}/tracking/settings`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const input = await body(request, ["timeZone"]);
      if (!input || typeof input.timeZone !== "string" || !input.timeZone || input.timeZone.length > 64) return invalid(["/timeZone"]);
      const zone = canonicalZone(input.timeZone);
      if (!zone) return problem(422, "time zone not recognised", "TIME_ZONE_INVALID");
      if (g.account.settings && g.account.settings.timeZone !== zone) {
        return problem(409, "tracking time zone is already set", "TIME_ZONE_LOCKED");
      }
      g.account.settings ??= { timeZone: zone, startedOn: localDate(new Date(now()), zone) };
      return ok(g.account.settings);
    }),

    http.get(`${baseUrl}/tracking/check-ins`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const r = range(request);
      if (!r) return problem(422, "invalid date range", "RANGE_INVALID");
      const rows = g.account.checkIns
        .filter((c) => c.localDate >= r.from && c.localDate <= r.to)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
      return ok({ checkIns: rows.map(checkInOut) });
    }),

    http.post(`${baseUrl}/tracking/check-ins`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const settings = g.account.settings;
      if (!settings) return problem(409, "set the tracking time zone first", "TIME_ZONE_REQUIRED");
      const input = await body(request, ["versionId", "occurredAt", "craving", "mood", "triggerKeys"]);
      if (!input) return invalid(["/"]);
      const bad: string[] = [];
      if (typeof input.versionId !== "string" || !input.versionId) bad.push("/versionId");
      if (!isStrictInstant(input.occurredAt)) bad.push("/occurredAt");
      if (!intIn(input.craving, 0, 10)) bad.push("/craving");
      if (!intIn(input.mood, 1, 5)) bad.push("/mood");
      const keys = input.triggerKeys;
      if (!Array.isArray(keys) || keys.length > 7 || keys.some((k) => typeof k !== "string") || new Set(keys).size !== keys.length) {
        bad.push("/triggerKeys");
      }
      if (bad.length) return invalid(bad);
      if (outOfWindow(input.occurredAt as string, settings)) return problem(422, "occurredAt is out of range", "OCCURRED_AT_OUT_OF_RANGE");
      const versionId = input.versionId as string;
      const isStale = stale(versionId);
      if (isStale) return isStale;
      const l = lists(versionId);
      const fields = (keys as string[])
        .map((k, i) => (KEY.test(k) && l.triggers.has(k) ? null : `/triggerKeys/${i}`))
        .filter((f): f is string => f !== null);
      if (fields.length) return problem(422, "tracking key invalid", "TRACKING_KEY_INVALID", { fields });
      const row: StoredCheckIn = {
        checkInId: crypto.randomUUID(),
        versionId,
        occurredAt: new Date(input.occurredAt as string).toISOString(),
        localDate: localDate(new Date(input.occurredAt as string), settings.timeZone),
        craving: input.craving as number,
        mood: input.mood as number,
        triggerKeys: keys as string[],
        recordedAt: new Date(now()).toISOString(),
      };
      g.account.checkIns.push(row);
      return ok(checkInOut(row), 201);
    }),

    http.delete(`${baseUrl}/tracking/check-ins/:checkInId`, async ({ request, params }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const index = g.account.checkIns.findIndex((c) => c.checkInId === params.checkInId);
      if (index < 0) return problem(404, "not found: check-in");
      const recordedAt = g.account.checkIns[index]!.recordedAt;
      if (!recordedAt || now() >= Date.parse(recordedAt) + DAY_MS) {
        return problem(409, "check-in can no longer be removed", "CHECK_IN_LOCKED");
      }
      g.account.checkIns.splice(index, 1);
      return new HttpResponse(null, { status: 204, headers: NO_STORE });
    }),

    http.get(`${baseUrl}/tracking/lapses`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const r = range(request);
      if (!r) return problem(422, "invalid date range", "RANGE_INVALID");
      const rows = g.account.lapses
        .filter((l) => l.localDate >= r.from && l.localDate <= r.to)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
      return ok({ lapses: rows.map(lapseOut) });
    }),

    http.post(`${baseUrl}/tracking/lapses`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const settings = g.account.settings;
      if (!settings) return problem(409, "set the tracking time zone first", "TIME_ZONE_REQUIRED");
      const input = await body(request, ["versionId", "occurredAt", "durationMinutes", "channelKey", "triggerKey", "actionChannelKey"]);
      if (!input) return invalid(["/"]);
      const bad: string[] = [];
      if (typeof input.versionId !== "string" || !input.versionId) bad.push("/versionId");
      if (!isStrictInstant(input.occurredAt)) bad.push("/occurredAt");
      if (!intIn(input.durationMinutes, 1, 1440)) bad.push("/durationMinutes");
      for (const f of ["channelKey", "triggerKey", "actionChannelKey"]) if (typeof input[f] !== "string") bad.push(`/${f}`);
      if (bad.length) return invalid(bad);
      if (outOfWindow(input.occurredAt as string, settings)) return problem(422, "occurredAt is out of range", "OCCURRED_AT_OUT_OF_RANGE");
      const versionId = input.versionId as string;
      const isStale = stale(versionId);
      if (isStale) return isStale;
      const l = lists(versionId);
      const fields: string[] = [];
      const channelKey = input.channelKey as string;
      const triggerKey = input.triggerKey as string;
      const actionChannelKey = input.actionChannelKey as string;
      if (!KEY.test(channelKey) || !l.channels.has(channelKey)) fields.push("/channelKey");
      if (!KEY.test(triggerKey) || !l.triggers.has(triggerKey)) fields.push("/triggerKey");
      if (!KEY.test(actionChannelKey) || !l.channels.has(actionChannelKey)) fields.push("/actionChannelKey");
      if (fields.length) return problem(422, "tracking key invalid", "TRACKING_KEY_INVALID", { fields });
      const recordedAt = now();
      const row: StoredLapse = {
        lapseId: crypto.randomUUID(),
        versionId,
        occurredAt: new Date(input.occurredAt as string).toISOString(),
        localDate: localDate(new Date(input.occurredAt as string), settings.timeZone),
        durationMinutes: input.durationMinutes as number,
        channelKey,
        triggerKey,
        actionChannelKey,
        recordedAt: new Date(recordedAt).toISOString(),
        deletableUntil: new Date(recordedAt + DAY_MS).toISOString(),
      };
      g.account.lapses.push(row);
      return ok({ lapse: lapseOut(row), streak: streak(g.account) }, 201);
    }),

    http.delete(`${baseUrl}/tracking/lapses/:lapseId`, async ({ request, params }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const index = g.account.lapses.findIndex((l) => l.lapseId === params.lapseId);
      if (index < 0) return problem(404, "not found: lapse");
      if (now() >= Date.parse(g.account.lapses[index]!.deletableUntil)) {
        return problem(409, "lapse can no longer be removed", "LAPSE_LOCKED");
      }
      g.account.lapses.splice(index, 1);
      return ok(streak(g.account));
    }),

    http.get(`${baseUrl}/tracking/streak`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      return ok(streak(g.account));
    }),
  ];
}
