import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupServer } from "msw/node";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import type { AssessmentVersionData } from "@masaha/assessment";
import { createTrackingHandlers, createTrackingStore, localDate, type TrackingMockContext } from "./tracking.js";

/** The tracking mock against contract 0.10.0-draft: gate order, codes, shapes, no echoed value. */
const ORIGIN = "http://localhost";
const CSRF = "ok";
const server = setupServer();
const seed = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "..", "data", "assessment-v0.json"), "utf8")) as AssessmentVersionData & {
  triggers: { key: string; title: string }[];
  channels: { key: string; title: string; counterAction: string }[];
};
const spec = parse(readFileSync(path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"), "utf8")) as {
  components: { schemas: Record<string, unknown> };
};
const ajv = new Ajv2020({ strict: false, discriminator: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const conforms = (name: string, body: unknown) => {
  const validate = ajv.getSchema(`masaha#/components/schemas/${name}`)!;
  expect(validate(body), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
};

type Actor = ReturnType<TrackingMockContext["actor"]>;
let actor: Actor;
let clock: number;
let active: string;
let surfaceDisabled: boolean;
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
const at = (msAgo: number) => new Date(clock - msAgo).toISOString();
const checkIn = (over: Record<string, unknown> = {}) => ({ versionId: "assessment-v0", occurredAt: at(60_000), craving: 2, mood: 4, triggerKeys: ["stress"], ...over });
const lapse = (over: Record<string, unknown> = {}) => ({
  versionId: "assessment-v0",
  occurredAt: at(60_000),
  durationMinutes: 15,
  channelKey: "tube",
  triggerKey: "stress",
  actionChannelKey: "tube",
  ...over,
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  actor = participant();
  clock = Date.parse("2026-11-28T09:00:00Z");
  active = "assessment-v0";
  surfaceDisabled = false;
  server.resetHandlers(
    ...createTrackingHandlers(createTrackingStore(), {
      baseUrl: `${ORIGIN}/api`,
      latency: 0,
      get surfaceDisabled() {
        return surfaceDisabled;
      },
      actor: () => actor,
      activeVersionId: () => active,
      document: () => seed,
      csrfValid: (request) => request.headers.get("x-masaha-csrf") === CSRF,
      now: () => clock,
    }),
  );
});

describe("tracking mock: gates in the contract's order, all no-store", () => {
  it.each([
    ["401", () => (actor = null), 401, undefined],
    ["surface disabled", () => (surfaceDisabled = true), 403, "PARTICIPANT_SURFACE_DISABLED"],
    ["staff", () => (actor = participant({ roles: ["reviewer"], pendingConsents: ["x"] })), 403, "PARTICIPANT_ONLY"],
    ["guest", () => (actor = participant({ guest: true, emailVerified: false, pendingConsents: ["x"] })), 403, "EMAIL_VERIFICATION_REQUIRED"],
    ["notice", () => (actor = participant({ pendingConsents: ["participant_privacy_notice"] })), 409, "CONSENT_VERSION_STALE"],
  ])("%s", async (_what, arrange, status, code) => {
    arrange();
    for (const [method, pathname, body] of [
      ["GET", "/tracking/options"],
      ["GET", "/tracking/settings"],
      ["PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" }],
      ["GET", "/tracking/check-ins?from=2026-11-01&to=2026-11-28"],
      ["POST", "/tracking/check-ins", checkIn()],
      ["GET", "/tracking/lapses?from=2026-11-01&to=2026-11-28"],
      ["POST", "/tracking/lapses", lapse()],
      ["DELETE", "/tracking/lapses/x"],
      ["GET", "/tracking/streak"],
    ] as [string, string, unknown?][]) {
      const res = await call(method, pathname, body);
      expect(res.status, `${method} ${pathname}`).toBe(status);
      expect(res.body.code).toBe(code);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("a mutation without CSRF is 403 PERMISSION_DENIED", async () => {
    expect((await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" }, "wrong")).body.code).toBe("PERMISSION_DENIED");
  });
});

describe("tracking mock: behaviour", () => {
  it("options verbatim; set-once zone; reads empty before; writes TIME_ZONE_REQUIRED before", async () => {
    const options = await call("GET", "/tracking/options");
    conforms("TrackingOptions", options.body);
    expect(options.body.channels).toEqual(seed.channels.map(({ key, title, counterAction }) => ({ key, title, counterAction })));
    expect((await call("GET", "/tracking/streak")).body.today).toBeNull();
    expect((await call("POST", "/tracking/check-ins", checkIn())).body.code).toBe("TIME_ZONE_REQUIRED");
    const set = await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" });
    expect(set.body).toEqual({ timeZone: "Asia/Riyadh", startedOn: "2026-11-28" });
    expect((await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" })).status).toBe(200);
    expect((await call("PUT", "/tracking/settings", { timeZone: "Africa/Cairo" })).body.code).toBe("TIME_ZONE_LOCKED");
    expect((await call("PUT", "/tracking/settings", { timeZone: "+03:00" })).body.code).toBe("TIME_ZONE_INVALID");
  });

  it("each account has its own tracking", async () => {
    await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" });
    actor = participant({ accountId: "p2" });
    expect((await call("GET", "/tracking/settings")).body).toEqual({ timeZone: null, startedOn: null });
  });

  it("check-in: shape, fields only on a bad key, stale version with currentVersionId", async () => {
    await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" });
    const res = await call("POST", "/tracking/check-ins", checkIn());
    expect(res.status).toBe(201);
    conforms("CheckIn", res.body);
    const bad = await call("POST", "/tracking/check-ins", checkIn({ triggerKeys: ["stress", "https-site"] }));
    expect(bad.status).toBe(422);
    conforms("TrackingKeyInvalidProblem", bad.body);
    expect(bad.body.fields).toEqual(["/triggerKeys/1"]);
    expect(JSON.stringify(bad.body)).not.toContain("https-site");
    active = "assessment-v1";
    const stale = await call("POST", "/tracking/check-ins", checkIn());
    conforms("TrackingOptionsStaleProblem", stale.body);
    expect(stale.body.currentVersionId).toBe("assessment-v1");
    expect((await call("POST", "/tracking/check-ins", checkIn({ note: "x" }))).status).toBe(400);
    for (const occurredAt of ["2026-02-30T10:00:00Z", "2026-11-28T08:00Z", "2026-11-28T08:00:00"]) {
      expect((await call("POST", "/tracking/check-ins", checkIn({ occurredAt }))).status).toBe(400);
    }
    expect((await call("GET", "/tracking/check-ins?from=2026-13-01&to=2026-13-02")).body.code).toBe("RANGE_INVALID");
    expect((await call("POST", "/tracking/check-ins", checkIn({ occurredAt: at(-6 * 60_000) }))).body.code).toBe("OCCURRED_AT_OUT_OF_RANGE");
  });

  it("check-in removal (0.18.0-draft): deletableUntil, 204 inside 24 h, CHECK_IN_LOCKED after", async () => {
    clock = Date.parse("2026-11-25T09:00:00Z");
    await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" });
    clock = Date.parse("2026-11-28T09:00:00Z");
    const kept = await call("POST", "/tracking/check-ins", checkIn());
    const wrong = await call("POST", "/tracking/check-ins", checkIn({ craving: 9 }));
    conforms("CheckIn", wrong.body);
    expect(wrong.body.deletableUntil).toBe("2026-11-29T09:00:00.000Z");
    const remove = (id: string) =>
      fetch(`${ORIGIN}/api/tracking/check-ins/${id}`, {
        method: "DELETE",
        headers: { "x-masaha-csrf": CSRF },
      });
    const removed = await remove(wrong.body.checkInId);
    expect(removed.status).toBe(204);
    expect(removed.headers.get("cache-control")).toBe("no-store");
    expect((await remove(wrong.body.checkInId)).status).toBe(404);
    const list = await call("GET", "/tracking/check-ins?from=2026-11-01&to=2026-11-29");
    expect(list.body.checkIns.map((c: { checkInId: string }) => c.checkInId)).toEqual([kept.body.checkInId]);
    clock += 24 * 3_600_000;
    const locked = await remove(kept.body.checkInId);
    expect(locked.status).toBe(409);
    conforms("CheckInLockedProblem", await locked.json());
    // Without the CSRF header nothing is removed.
    clock -= 60_000;
    const noCsrf = await fetch(`${ORIGIN}/api/tracking/check-ins/${kept.body.checkInId}`, { method: "DELETE" });
    expect(noCsrf.status).toBe(403);
  });

  it("lapse, streak, delete inside 24 h, LAPSE_LOCKED after", async () => {
    clock = Date.parse("2026-11-25T09:00:00Z");
    await call("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" });
    clock = Date.parse("2026-11-28T09:00:00Z");
    const recorded = await call("POST", "/tracking/lapses", lapse());
    expect(recorded.status).toBe(201);
    conforms("LapseRecorded", recorded.body);
    expect(recorded.body.streak).toMatchObject({ currentStreakDays: 0, longestStreakDays: 3, totalCleanDays: 3 });
    expect(recorded.body.lapse.action.counterAction).toBe(seed.channels.find((c) => c.key === "tube")!.counterAction);
    const second = await call("POST", "/tracking/lapses", lapse());
    clock += 24 * 3_600_000;
    expect((await call("DELETE", `/tracking/lapses/${second.body.lapse.lapseId}`)).body.code).toBe("LAPSE_LOCKED");
    clock -= 60_000;
    const removed = await call("DELETE", `/tracking/lapses/${recorded.body.lapse.lapseId}`);
    expect(removed.status).toBe(200);
    conforms("StreakSummary", removed.body);
    expect((await call("DELETE", `/tracking/lapses/${recorded.body.lapse.lapseId}`)).status).toBe(404);
    const list = await call("GET", "/tracking/lapses?from=2026-11-01&to=2026-11-29");
    conforms("LapseList", list.body);
    expect(list.body.lapses).toHaveLength(1);
    expect((await call("GET", "/tracking/lapses?from=2026-11-29&to=2026-11-01")).body.code).toBe("RANGE_INVALID");
  });

  it("localDate splits DST days by the zone's midnight", () => {
    expect(localDate(new Date("2026-03-29T23:00:00Z"), "Europe/London")).toBe("2026-03-30");
    expect(localDate(new Date("2026-10-24T23:00:00Z"), "Europe/London")).toBe("2026-10-25");
  });
});
