/**
 * Mock handlers for pattern insights and in-app reminders (ARENA-010, contract 0.13.0-draft,
 * D47). The rules are the API's, written out again here the way `tracking.ts` writes out the streak:
 * 28 local days ending today, only records whose time has come, a risk event = a lapse or a
 * check-in with craving ≥ 7, peak hours from 2 events up (at most 3, most events first, ties by the
 * earlier hour, empty below 3 risk events), the top trigger from 3 mentions, the risk reminder 30
 * minutes before the first peak hour, and the reminders due by the current wall-clock time.
 *
 * Gate order, as everywhere in the participant mock: 401 → CSRF 403 (mutations) →
 * PARTICIPANT_SURFACE_DISABLED → PARTICIPANT_ONLY → EMAIL_VERIFICATION_REQUIRED →
 * CONSENT_VERSION_STALE → 409 PATHWAY_REFERRAL_ACTIVE on the two reads only (the settings are an
 * account setting and stay available during a referral). Everything is `no-store`, everything is
 * computed on read, and the two switches live in this module's memory only.
 */
import { http, HttpResponse, type RequestHandler } from "msw";
import type { Insights, Reminder, ReminderList, ReminderSettings } from "@masaha/contracts";
import { STAFF_ROLES, type AssessmentVersionData } from "@masaha/assessment";
import { localDate, type AccountTracking } from "./tracking.js";

const NO_STORE = { "cache-control": "no-store" } as const;
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 28;
const RISK_CRAVING = 7;
const SUFFICIENT_EVENTS = 3;
const PEAK_MAX_HOURS = 3;
const PEAK_MIN_EVENTS = 2;
const TRIGGER_MIN_MENTIONS = 3;
const LEAD_MINUTES = 30;

const problem = (
  status: number,
  title: string,
  code?: string,
  extra: Record<string, unknown> = {},
) =>
  HttpResponse.json(
    { type: "about:blank", title, status, ...(code ? { code } : {}), ...extra },
    { status, headers: { ...NO_STORE, "content-type": "application/problem+json" } },
  );
const ok = (body: unknown) => HttpResponse.json(body as never, { status: 200, headers: NO_STORE });
const invalid = (fields: string[]) =>
  problem(400, "request validation failed", undefined, { detail: `invalid: ${fields.join(", ")}` });

export interface InsightStore {
  settings: Record<string, ReminderSettings>;
  /** Web Push subscriptions by account (0.18.0-draft): endpoints only, newest last, at most 5. */
  pushEndpoints?: Record<string, string[]>;
}

export function createInsightStore(): InsightStore {
  return { settings: {}, pushEndpoints: {} };
}

/**
 * The mock's VAPID public key: a well-formed, fixed P-256 point (65 bytes, base64url). It signs
 * nothing — the mock never sends a push — and only lets the client build a subscription.
 */
export const MOCK_PUSH_PUBLIC_KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const PUSH_KEY = /^[A-Za-z0-9_-]{80,100}$/;
const PUSH_AUTH = /^[A-Za-z0-9_-]{16,32}$/;
const isEndpoint = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 1024 && /^https:\/\/\S+$/.test(value);

export interface InsightsMockContext {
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
  csrfValid: (request: Request) => boolean;
  /**
   * Advances whenever the session is replaced or revoked, also back into the same account. Unset
   * in unit tests, where the account binding alone applies.
   */
  sessionGeneration?: () => number;
  /** The caller's own tracking record; null before the tracking zone is set. */
  tracking: () => AccountTracking | null;
  document: (versionId?: string) => AssessmentVersionData;
  activeVersionId: () => string;
  pathwayReferralActive: () => boolean;
  /** Tests move the clock. */
  now?: () => number;
}

// ──────────────────────────────────────────── the rules (pure)

interface Totals {
  today: string | null;
  windowDays: number;
  riskEvents: number;
  sufficient: boolean;
  peakHours: Insights["peakHours"];
  topTrigger: { key: string; mentions: number; versionId: string } | null;
  riskReminder: string | null;
  nowMinutes: number;
  checkedInToday: boolean;
}

const emptyTotals = (): Totals => ({
  today: null,
  windowDays: 0,
  riskEvents: 0,
  sufficient: false,
  peakHours: [],
  topTrigger: null,
  riskReminder: null,
  nowMinutes: 0,
  checkedInToday: false,
});

/** HH:MM → minutes of the day. */
const minutesOf = (time: string): number => {
  const [hours, minutes] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
};

const formatMinutes = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** `[from, until)` as times of day; a window whose until is not after its from wraps midnight. */
export function isDueAt(nowMinutes: number, from: string, until: string): boolean {
  const start = minutesOf(from);
  const end = minutesOf(until);
  return end > start
    ? nowMinutes >= start && nowMinutes < end
    : nowMinutes >= start || nowMinutes < end;
}

const shiftDate = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** YYYY-MM-DD and wall-clock minutes of `instant` in `zone`. */
export function wallClock(instant: Date, zone: string): { localDate: string; minutes: number } {
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
  };
}

/** The same numbers the API computes, from the mock's own in-memory rows. */
export function computeInsights(
  account: AccountTracking,
  now: number,
  riskReminderEnabled: boolean,
): Totals {
  if (!account.settings) return emptyTotals();
  const { timeZone, startedOn } = account.settings;
  const today = localDate(new Date(now), timeZone);
  const earliest = shiftDate(today, -(WINDOW_DAYS - 1));
  const start = startedOn > earliest ? startedOn : earliest;
  const windowDays = start > today ? 0 : Math.min(daysBetween(start, today) + 1, WINDOW_DAYS);

  const inWindow = (row: { occurredAt: string; localDate: string }) =>
    Date.parse(row.occurredAt) <= now && row.localDate >= start && row.localDate <= today;
  const checkIns = account.checkIns.filter(inWindow);
  const lapses = account.lapses.filter(inWindow);

  const perHour = new Map<number, number>();
  const addEvent = (occurredAt: string) => {
    const hour = Math.floor(wallClock(new Date(occurredAt), timeZone).minutes / 60) % 24;
    perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
  };
  for (const lapse of lapses) addEvent(lapse.occurredAt);
  for (const checkIn of checkIns) if (checkIn.craving >= RISK_CRAVING) addEvent(checkIn.occurredAt);

  const riskEvents = [...perHour.values()].reduce((sum, count) => sum + count, 0);
  const sufficient = riskEvents >= SUFFICIENT_EVENTS;
  const peakHours = sufficient
    ? [...perHour.entries()]
        .filter(([, events]) => events >= PEAK_MIN_EVENTS)
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, PEAK_MAX_HOURS)
        .map(([hour, events]) => ({ hour, events }))
    : [];

  const mentions = new Map<string, { mentions: number; versionId: string; at: number }>();
  const mention = (key: string, versionId: string, occurredAt: string) => {
    const at = Date.parse(occurredAt);
    const current = mentions.get(key);
    if (!current) mentions.set(key, { mentions: 1, versionId, at });
    else {
      current.mentions += 1;
      // Newest record wins; equal instants by the greater versionId (code-point order), as the API.
      if (at > current.at || (at === current.at && versionId > current.versionId)) {
        current.at = at;
        current.versionId = versionId;
      }
    }
  };
  for (const lapse of lapses) mention(lapse.triggerKey, lapse.versionId, lapse.occurredAt);
  for (const checkIn of checkIns) {
    for (const key of checkIn.triggerKeys) mention(key, checkIn.versionId, checkIn.occurredAt);
  }
  const best = [...mentions.entries()].sort(
    (a, b) => b[1].mentions - a[1].mentions || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  )[0];

  const nowMinutes = wallClock(new Date(now), timeZone).minutes;
  const peak = peakHours[0];
  return {
    today,
    windowDays,
    riskEvents,
    sufficient,
    peakHours,
    topTrigger:
      best && best[1].mentions >= TRIGGER_MIN_MENTIONS
        ? { key: best[0], mentions: best[1].mentions, versionId: best[1].versionId }
        : null,
    riskReminder:
      riskReminderEnabled && peak
        ? formatMinutes((peak.hour * 60 - LEAD_MINUTES + 1440) % 1440)
        : null,
    nowMinutes,
    checkedInToday: checkIns.some((checkIn) => checkIn.localDate === today),
  };
}

// ──────────────────────────────────────────── handlers

export function createInsightsHandlers(
  store: InsightStore,
  ctx: InsightsMockContext,
): RequestHandler[] {
  const { baseUrl } = ctx;
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const pause = () =>
    ctx.latency > 0
      ? new Promise<void>((resolve) => setTimeout(resolve, ctx.latency))
      : Promise.resolve();

  const gate = (
    request: Request,
    selfGuided: boolean,
  ): { accountId: string } | { denied: Response } => {
    const actor = ctx.actor();
    if (!actor) return { denied: problem(401, "no session") };
    if (request.method !== "GET" && !ctx.csrfValid(request)) {
      return { denied: problem(403, "csrf token missing", "PERMISSION_DENIED") };
    }
    if (ctx.surfaceDisabled)
      return {
        denied: problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED"),
      };
    if (actor.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      return { denied: problem(403, "staff account", "PARTICIPANT_ONLY") };
    }
    if (!actor.emailVerified)
      return { denied: problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED") };
    if (actor.pendingConsents.length > 0) {
      return { denied: problem(409, "consents pending", "CONSENT_VERSION_STALE") };
    }
    if (selfGuided && ctx.pathwayReferralActive()) {
      return { denied: problem(409, "the plan is paused", "PATHWAY_REFERRAL_ACTIVE") };
    }
    return { accountId: actor.accountId };
  };

  const settingsOf = (accountId: string): ReminderSettings =>
    store.settings[accountId] ?? { riskReminder: false, checkInReminder: false };

  /** The active version's title for a key, else the newest naming record's version, else the key. */
  const titleOf = (key: string, versionId: string): string => {
    const triggers = (version: AssessmentVersionData) =>
      (version as unknown as { triggers?: { key: string; title: string }[] }).triggers ?? [];
    const active = triggers(ctx.document(ctx.activeVersionId())).find(
      (trigger) => trigger.key === key,
    );
    if (active) return active.title;
    const named = triggers(ctx.document(versionId)).find((trigger) => trigger.key === key);
    return named?.title ?? key;
  };

  const insightsFor = (accountId: string): { totals: Totals; insights: Insights } => {
    const account = ctx.tracking() ?? { settings: null, checkIns: [], lapses: [] };
    const settings = settingsOf(accountId);
    const totals = computeInsights(account, now(), settings.riskReminder);
    return {
      totals,
      insights: {
        timeZone: account.settings?.timeZone ?? null,
        today: totals.today,
        windowDays: totals.windowDays,
        riskEvents: totals.riskEvents,
        sufficient: totals.sufficient,
        peakHours: totals.peakHours,
        topTrigger: totals.topTrigger
          ? {
              key: totals.topTrigger.key,
              title: titleOf(totals.topTrigger.key, totals.topTrigger.versionId),
              mentions: totals.topTrigger.mentions,
            }
          : null,
        riskReminder: totals.riskReminder,
      },
    };
  };

  return [
    /** Push reminders (0.18.0-draft): the key, and the subscriptions keyed by endpoint. */
    http.get(`${baseUrl}/participant/push/key`, async ({ request }) => {
      await pause();
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      return ok({ publicKey: MOCK_PUSH_PUBLIC_KEY });
    }),

    http.put(`${baseUrl}/participant/push/subscription`, async ({ request }) => {
      await pause();
      const value = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      const keys = value?.keys as Record<string, unknown> | undefined;
      const bad: string[] = [];
      if (!value || typeof value !== "object" || Array.isArray(value)) bad.push("/");
      else {
        if (Object.keys(value).some((k) => k !== "endpoint" && k !== "keys")) bad.push("/");
        if (!isEndpoint(value.endpoint)) bad.push("/endpoint");
        if (
          !keys ||
          typeof keys !== "object" ||
          Object.keys(keys).some((k) => k !== "p256dh" && k !== "auth") ||
          typeof keys.p256dh !== "string" ||
          !PUSH_KEY.test(keys.p256dh) ||
          typeof keys.auth !== "string" ||
          !PUSH_AUTH.test(keys.auth)
        )
          bad.push("/keys");
      }
      if (bad.length) return invalid(bad);
      const endpoints = ((store.pushEndpoints ??= {})[g.accountId] ??= []);
      const endpoint = value!.endpoint as string;
      const kept = endpoints.filter((known) => known !== endpoint);
      kept.push(endpoint);
      store.pushEndpoints[g.accountId] = kept.slice(-5);
      return new HttpResponse(null, { status: 204, headers: NO_STORE });
    }),

    http.delete(`${baseUrl}/participant/push/subscription`, async ({ request }) => {
      await pause();
      const value = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      // A device can always be removed: no consent gate (the block's rule).
      const actor = ctx.actor();
      if (!actor) return problem(401, "no session");
      if (!ctx.csrfValid(request)) return problem(403, "csrf token missing", "PERMISSION_DENIED");
      if (ctx.surfaceDisabled)
        return problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED");
      if (actor.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role)))
        return problem(403, "staff account", "PARTICIPANT_ONLY");
      if (!actor.emailVerified)
        return problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED");
      if (!value || !isEndpoint(value.endpoint) || Object.keys(value).length !== 1)
        return invalid(["/endpoint"]);
      const endpoints = store.pushEndpoints?.[actor.accountId] ?? [];
      if (store.pushEndpoints)
        store.pushEndpoints[actor.accountId] = endpoints.filter((known) => known !== value.endpoint);
      return new HttpResponse(null, { status: 204, headers: NO_STORE });
    }),

    http.get(`${baseUrl}/insights`, async ({ request }) => {
      await pause();
      const g = gate(request, true);
      if ("denied" in g) return g.denied;
      return ok(insightsFor(g.accountId).insights);
    }),

    http.get(`${baseUrl}/reminders`, async ({ request }) => {
      await pause();
      const g = gate(request, true);
      if ("denied" in g) return g.denied;
      const { totals } = insightsFor(g.accountId);
      const settings = settingsOf(g.accountId);
      const reminders: Reminder[] = [];
      const peak = totals.peakHours[0];
      if (totals.riskReminder && peak) {
        const window = {
          from: totals.riskReminder,
          until: formatMinutes(((peak.hour + 1) * 60) % 1440),
        };
        if (isDueAt(totals.nowMinutes, window.from, window.until)) {
          reminders.push({ kind: "riskWindow", ...window });
        }
      }
      if (
        settings.checkInReminder &&
        !totals.checkedInToday &&
        isDueAt(totals.nowMinutes, "18:00", "00:00")
      ) {
        reminders.push({ kind: "checkInDue", from: "18:00", until: "00:00" });
      }
      return ok({ today: totals.today, reminders } satisfies ReminderList);
    }),

    http.get(`${baseUrl}/participant/reminder-settings`, async ({ request }) => {
      await pause();
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      return ok(settingsOf(g.accountId));
    }),

    http.put(`${baseUrl}/participant/reminder-settings`, async ({ request }) => {
      // The request is bound to the SESSION that started it, not just its account: the account and
      // the session generation are taken before anything is awaited, and both must be unchanged when
      // the body has arrived (a sign-out and sign-in to the same account advances the generation).
      // The gates run after the body, and nothing is awaited between them and the write, so a held
      // request writes nothing once its session has ended. The CSRF token alone cannot tell
      // sessions apart: the wired mock uses one token for every session.
      const startedBy = ctx.actor()?.accountId ?? null;
      const generation = ctx.sessionGeneration?.() ?? 0;
      await pause();
      const value = (await request.json().catch(() => null)) as unknown;
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      if (
        startedBy === null ||
        g.accountId !== startedBy ||
        (ctx.sessionGeneration?.() ?? 0) !== generation
      ) {
        return problem(401, "the session that sent this request has ended");
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(["/"]);
      const input = value as Record<string, unknown>;
      if (Object.keys(input).some((key) => !["riskReminder", "checkInReminder"].includes(key))) {
        return invalid(["/"]);
      }
      const fields = ["riskReminder", "checkInReminder"].filter(
        (field) => typeof input[field] !== "boolean",
      );
      if (fields.length) return invalid(fields.map((field) => `/${field}`));
      store.settings[g.accountId] = {
        riskReminder: input.riskReminder as boolean,
        checkInReminder: input.checkInReminder as boolean,
      };
      return ok(store.settings[g.accountId]);
    }),
  ];
}

// ──────────────────────────────────────────── the e2e scenario's rows

/**
 * Mock-only (`?mock=insights`): deterministic rows in the caller's own tracking record, so the
 * insights e2e asserts the card's numbers without depending on the hour the browser runs at.
 *
 * Three check-ins yesterday at 20:10, 20:20 and 20:40 in Asia/Riyadh, all naming the version's first
 * trigger with craving 8: three risk events (sufficient), one peak hour (20, three events) and a top
 * trigger with three mentions. Asia/Riyadh has no DST, so those wall times are stable.
 */
export function seedInsightsScenario(
  account: AccountTracking,
  options: { triggers: { key: string }[]; versionId: string },
  now: number,
  timeZone = "Asia/Riyadh",
): void {
  const today = localDate(new Date(now), timeZone);
  const yesterday = shiftDate(today, -1);
  const key = options.triggers[0]?.key ?? "stress";
  account.settings = { timeZone, startedOn: shiftDate(today, -30) };
  for (const minute of ["10", "20", "40"]) {
    const occurredAt = new Date(`${yesterday}T20:${minute}:00+03:00`);
    account.checkIns.push({
      checkInId: `seed-checkin-${minute}`,
      versionId: options.versionId,
      occurredAt: occurredAt.toISOString(),
      localDate: localDate(occurredAt, timeZone),
      craving: 8,
      mood: 3,
      triggerKeys: [key],
    });
  }
}
