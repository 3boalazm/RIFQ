import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import type { AssessmentVersionData } from "@masaha/assessment";
import {
  createInsightStore,
  createInsightsHandlers,
  computeInsights,
  isDueAt,
  wallClock,
  type InsightsMockContext,
} from "./insights.js";
import {
  createTrackingStore,
  localDate,
  type AccountTracking,
  type TrackingStore,
} from "./tracking.js";

/**
 * The insights mock against contract 0.13.0-draft: the same gates, codes and shapes as the API, the
 * same numbers from the same in-memory rows. The API's own rules are unit-tested in
 * `apps/api/test/unit/insight-rules.test.ts`; this file proves the mock does not drift.
 */
const ORIGIN = "http://localhost";
const CSRF = "ok";
const ZONE = "Asia/Riyadh";
const server = setupServer();
const seed = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "..", "data", "assessment-v0.json"), "utf8"),
) as AssessmentVersionData & { triggers: { key: string; title: string }[] };
const spec = parse(
  readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  ),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false, discriminator: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const conforms = (name: string, body: unknown) => {
  const validate = ajv.getSchema(`masaha#/components/schemas/${name}`)!;
  expect(validate(body), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
};

type Actor = ReturnType<InsightsMockContext["actor"]>;
let actor: Actor;
let clock: number;
let surfaceDisabled: boolean;
let referral: boolean;
let trackingStore: TrackingStore;
let account: AccountTracking;
const participant = (over: Partial<NonNullable<Actor>> = {}): Actor => ({
  accountId: "p1",
  roles: ["user"],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
  ...over,
});

const call = async (method: string, pathname: string, body?: unknown, csrf = CSRF) => {
  const res = await fetch(`${ORIGIN}/api${pathname}`, {
    method,
    headers: { "content-type": "application/json", "x-masaha-csrf": csrf },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads arbitrary response fields
  const parsed = (await res.json()) as Record<string, any>;
  return { status: res.status, headers: res.headers, body: parsed };
};

const NOW = Date.parse("2026-11-28T12:00:00+03:00");
const zone = (startedOn = "2026-11-01") => {
  account.settings = { timeZone: ZONE, startedOn };
};
const addCheckIn = (occurredAt: string, craving: number, triggerKeys: string[] = []) => {
  const instant = new Date(occurredAt);
  account.checkIns.push({
    checkInId: crypto.randomUUID(),
    versionId: "assessment-v0",
    occurredAt: instant.toISOString(),
    localDate: localDate(instant, ZONE),
    craving,
    mood: 3,
    triggerKeys,
  });
};
const addLapse = (occurredAt: string, triggerKey = "stress") => {
  const instant = new Date(occurredAt);
  account.lapses.push({
    lapseId: crypto.randomUUID(),
    versionId: "assessment-v0",
    occurredAt: instant.toISOString(),
    localDate: localDate(instant, ZONE),
    durationMinutes: 20,
    channelKey: "tube",
    triggerKey,
    actionChannelKey: "tube",
    recordedAt: instant.toISOString(),
    deletableUntil: new Date(instant.getTime() + 86_400_000).toISOString(),
  });
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  actor = participant();
  clock = NOW;
  surfaceDisabled = false;
  referral = false;
  trackingStore = createTrackingStore();
  account = { settings: null, checkIns: [], lapses: [] };
  trackingStore.accounts.p1 = account;
  server.resetHandlers(
    ...createInsightsHandlers(createInsightStore(), {
      baseUrl: `${ORIGIN}/api`,
      latency: 0,
      get surfaceDisabled() {
        return surfaceDisabled;
      },
      actor: () => actor,
      csrfValid: (request) => request.headers.get("x-masaha-csrf") === CSRF,
      tracking: () => (actor ? (trackingStore.accounts[actor.accountId] ?? null) : null),
      document: () => seed,
      activeVersionId: () => "assessment-v0",
      pathwayReferralActive: () => referral,
      now: () => clock,
    }),
  );
});

describe("insights mock: gates in the contract's order, all no-store", () => {
  it.each([
    ["401", () => (actor = null), 401, undefined],
    ["surface disabled", () => (surfaceDisabled = true), 403, "PARTICIPANT_SURFACE_DISABLED"],
    [
      "staff",
      () => (actor = participant({ roles: ["reviewer"], pendingConsents: ["x"] })),
      403,
      "PARTICIPANT_ONLY",
    ],
    [
      "guest",
      () => (actor = participant({ guest: true, emailVerified: false, pendingConsents: ["x"] })),
      403,
      "EMAIL_VERIFICATION_REQUIRED",
    ],
    [
      "notice",
      () => (actor = participant({ pendingConsents: ["participant_privacy_notice"] })),
      409,
      "CONSENT_VERSION_STALE",
    ],
  ])("%s", async (_what, arrange, status, code) => {
    arrange();
    for (const [method, pathname, body] of [
      ["GET", "/insights"],
      ["GET", "/reminders"],
      ["GET", "/participant/reminder-settings"],
      ["PUT", "/participant/reminder-settings", { riskReminder: true, checkInReminder: true }],
    ] as [string, string, unknown?][]) {
      const res = await call(method, pathname, body);
      expect(res.status, `${method} ${pathname}`).toBe(status);
      expect(res.body.code).toBe(code);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("403 PERMISSION_DENIED for the PUT without CSRF", async () => {
    const res = await call(
      "PUT",
      "/participant/reminder-settings",
      { riskReminder: true, checkInReminder: true },
      "wrong",
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
  });

  it("a referral stops the two reads and leaves both settings routes answering", async () => {
    referral = true;
    for (const pathname of ["/insights", "/reminders"]) {
      const res = await call("GET", pathname);
      expect(res.status, pathname).toBe(409);
      expect(res.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect((await call("GET", "/participant/reminder-settings")).status).toBe(200);
    const saved = await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: false,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ riskReminder: true, checkInReminder: false });
    conforms("ReminderSettings", saved.body);
  });
});

describe("insights mock: behaviour", () => {
  it("answers its empty shape before the zone, and the settings default to off", async () => {
    const settings = await call("GET", "/participant/reminder-settings");
    conforms("ReminderSettings", settings.body);
    expect(settings.body).toEqual({ riskReminder: false, checkInReminder: false });

    const insights = await call("GET", "/insights");
    conforms("Insights", insights.body);
    expect(insights.body).toEqual({
      timeZone: null,
      today: null,
      windowDays: 0,
      riskEvents: 0,
      sufficient: false,
      peakHours: [],
      topTrigger: null,
      riskReminder: null,
    });

    const reminders = await call("GET", "/reminders");
    conforms("ReminderList", reminders.body);
    expect(reminders.body).toEqual({ today: null, reminders: [] });
  });

  it("400 names the field, echoes no value", async () => {
    const missing = await call("PUT", "/participant/reminder-settings", { riskReminder: true });
    expect(missing.status).toBe(400);
    expect(missing.body.detail).toBe("invalid: /checkInReminder");

    const wrong = await call("PUT", "/participant/reminder-settings", {
      riskReminder: "yes",
      checkInReminder: true,
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.detail).toBe("invalid: /riskReminder");
    expect(JSON.stringify(wrong.body)).not.toContain("yes");

    const extra = await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: true,
      at: "21:30",
    });
    expect(extra.status).toBe(400);
    expect(extra.body.detail).toBe("invalid: /");
    expect(JSON.stringify(extra.body)).not.toContain("21:30");
  });

  it("computes the window, the peak hour, the trigger and the reminder from the same rows", async () => {
    zone("2026-11-10");
    addCheckIn("2026-11-27T20:10:00+03:00", 8, ["stress"]);
    addCheckIn("2026-11-27T20:20:00+03:00", 7, ["stress"]);
    addCheckIn("2026-11-27T20:40:00+03:00", 2, ["stress"]);
    addCheckIn("2026-11-09T20:10:00+03:00", 9); // before startedOn
    addCheckIn("2026-11-28T12:05:00+03:00", 10); // 5 minutes ahead: not yet

    const off = await call("GET", "/insights");
    conforms("Insights", off.body);
    expect(off.body).toMatchObject({
      timeZone: ZONE,
      today: "2026-11-28",
      windowDays: 19,
      riskEvents: 2,
      sufficient: false,
      peakHours: [],
      riskReminder: null,
      topTrigger: { key: "stress", title: seed.triggers[0]!.title, mentions: 3 },
    });

    await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: false,
    });
    clock = Date.parse("2026-11-28T12:06:00+03:00");
    const on = await call("GET", "/insights");
    conforms("Insights", on.body);
    expect(on.body.riskEvents).toBe(3);
    expect(on.body.sufficient).toBe(true);
    expect(on.body.peakHours).toEqual([{ hour: 20, events: 2 }]);
    expect(on.body.riskReminder).toBe("19:30");
  });

  it("is due inside the reminder's window only, wrapping past midnight", async () => {
    zone();
    addCheckIn("2026-11-27T00:10:00+03:00", 9);
    addCheckIn("2026-11-27T00:20:00+03:00", 9);
    addLapse("2026-11-26T09:00:00+03:00");
    await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: false,
    });

    clock = Date.parse("2026-11-27T23:40:00+03:00");
    const due = await call("GET", "/reminders");
    conforms("ReminderList", due.body);
    expect(due.body).toEqual({
      today: "2026-11-27",
      reminders: [{ kind: "riskWindow", from: "23:30", until: "01:00" }],
    });

    clock = Date.parse("2026-11-27T23:00:00+03:00");
    expect((await call("GET", "/reminders")).body.reminders).toEqual([]);
    clock = Date.parse("2026-11-27T01:30:00+03:00");
    expect((await call("GET", "/reminders")).body.reminders).toEqual([]);
  });

  it("adds the daily reminder from 18:00 until today has a check-in", async () => {
    zone();
    await call("PUT", "/participant/reminder-settings", {
      riskReminder: false,
      checkInReminder: true,
    });

    clock = Date.parse("2026-11-28T17:59:00+03:00");
    expect((await call("GET", "/reminders")).body.reminders).toEqual([]);
    clock = Date.parse("2026-11-28T18:00:00+03:00");
    expect((await call("GET", "/reminders")).body).toEqual({
      today: "2026-11-28",
      reminders: [{ kind: "checkInDue", from: "18:00", until: "00:00" }],
    });

    addCheckIn("2026-11-28T12:00:00+03:00", 3);
    expect((await call("GET", "/reminders")).body.reminders).toEqual([]);
  });

  it("reads wall-clock hours, so a repeated DST hour is one hour and the skipped one is empty", () => {
    // Europe/London: 2026-10-25 01:10 BST and 01:10 GMT are the same wall-clock hour.
    expect(wallClock(new Date("2026-10-25T01:10:00+01:00"), "Europe/London").minutes).toBe(70);
    expect(wallClock(new Date("2026-10-25T01:10:00+00:00"), "Europe/London").minutes).toBe(70);
    // 2026-03-29 01:00 GMT is 02:00 BST: the 01:xx wall clock never happens that day.
    expect(wallClock(new Date("2026-03-29T00:59:00+00:00"), "Europe/London").minutes).toBe(59);
    expect(wallClock(new Date("2026-03-29T01:00:00+00:00"), "Europe/London").minutes).toBe(120);
    // A window starting in the skipped hour is due from the first minute that exists.
    expect(isDueAt(120, "01:30", "03:00")).toBe(true);
    expect(isDueAt(59, "01:30", "03:00")).toBe(false);
  });

  it("keeps the settings idempotent", async () => {
    const first = await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: true,
    });
    const second = await call("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: true,
    });
    expect(first.body).toEqual(second.body);
    expect((await call("GET", "/participant/reminder-settings")).body).toEqual({
      riskReminder: true,
      checkInReminder: true,
    });
  });
});

describe("insights mock: the fallback title source on equal instants (GPT on #43)", () => {
  it("takes the greater versionId whatever the row order, as the API", () => {
    zone();
    const when = "2026-11-27T20:00:00+03:00";
    addCheckIn(when, 8, ["stress"]);
    addCheckIn(when, 8, ["stress"]);
    addCheckIn("2026-11-26T09:00:00+03:00", 8, ["stress"]);
    account.checkIns[0]!.versionId = "assessment-v1";
    account.checkIns[1]!.versionId = "assessment-v2";
    expect(computeInsights(account, NOW, false).topTrigger?.versionId).toBe("assessment-v2");
    account.checkIns.reverse();
    expect(computeInsights(account, NOW, false).topTrigger?.versionId).toBe("assessment-v2");
  });
});

describe("push reminders mock (0.18.0-draft, D64)", () => {
  const send = (method: string, body: unknown, csrf = CSRF) =>
    fetch(`${ORIGIN}/api/participant/push/subscription`, {
      method,
      headers: { "content-type": "application/json", "x-masaha-csrf": csrf },
      body: JSON.stringify(body),
    });
  const subscription = (n: number) => ({
    endpoint: `https://push.example.invalid/device-${n}`,
    keys: { p256dh: "B" + "A".repeat(86), auth: "A".repeat(22) },
  });

  it("serves a well-formed key and accepts, confirms and removes a subscription", async () => {
    const key = await call("GET", "/participant/push/key");
    expect(key.status).toBe(200);
    expect(key.headers.get("cache-control")).toBe("no-store");
    expect(key.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,100}$/);
    expect((await send("PUT", subscription(1))).status).toBe(204);
    expect((await send("PUT", subscription(1))).status).toBe(204);
    expect((await send("DELETE", { endpoint: subscription(1).endpoint })).status).toBe(204);
    // Idempotent: removing what is not there still answers 204.
    expect((await send("DELETE", { endpoint: subscription(1).endpoint })).status).toBe(204);
  });

  it("refuses a malformed subscription by field, and a guest", async () => {
    expect((await send("PUT", { ...subscription(1), endpoint: "http://push.example.invalid/x" })).status).toBe(400);
    expect((await send("PUT", { ...subscription(1), expirationTime: null })).status).toBe(400);
    expect((await send("PUT", { endpoint: subscription(1).endpoint, keys: { p256dh: "short", auth: "x" } })).status).toBe(400);
    expect((await send("PUT", subscription(1), "wrong")).status).toBe(403);
    actor = participant({ emailVerified: false, guest: true });
    expect((await send("PUT", subscription(1))).status).toBe(403);
  });

  it("lets a device be removed with a notice pending, but not subscribed", async () => {
    actor = participant({ pendingConsents: ["participant_privacy"] });
    expect((await send("PUT", subscription(2))).status).toBe(409);
    expect((await send("DELETE", { endpoint: subscription(2).endpoint })).status).toBe(204);
  });
});
