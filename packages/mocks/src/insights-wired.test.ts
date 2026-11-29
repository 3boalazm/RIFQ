import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";
import type { Insights, ReminderList, ReminderSettings } from "@masaha/contracts";

/**
 * The insights handlers as the browser gets them (ARENA-010): registered only when the participant
 * surface is served, reading the same in-memory tracking store as the tracking handlers, with both
 * switches off by default and the reminder banner silent until they are on.
 */
const ORIGIN = "http://localhost";
const CSRF = "mock-csrf-token";
const server = setupServer();
const url = (pathname: string) => `${ORIGIN}/api${pathname}`;
const send = async (method: string, pathname: string, body?: unknown) => {
  const response = await fetch(url(pathname), {
    method,
    headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json().catch(() => null)) as Record<string, unknown>,
  };
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

async function participant(options: HandlerOptions) {
  server.resetHandlers(
    ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true, ...options }),
  );
  expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
  const current = await send("GET", "/consents/current");
  for (const consent of current.body as unknown as { consentKey: string; textVersion: string }[]) {
    expect((await send("POST", "/consents", { ...consent, accepted: true })).status).toBe(201);
  }
}

describe("wired insights and reminder mocks (ARENA-010)", () => {
  it("is off by default: an empty shape before the zone and no reminders", async () => {
    await participant({});
    const insights = await send("GET", "/insights");
    expect(insights.status).toBe(200);
    expect(insights.headers.get("cache-control")).toBe("no-store");
    expect(insights.body).toMatchObject({
      timeZone: null,
      today: null,
      riskEvents: 0,
      sufficient: false,
    });

    const settings = await send("GET", "/participant/reminder-settings");
    expect(settings.body).toEqual({
      riskReminder: false,
      checkInReminder: false,
    } satisfies ReminderSettings);

    const reminders = await send("GET", "/reminders");
    expect(reminders.body).toEqual({ today: null, reminders: [] } satisfies ReminderList);
  });

  it("serves the seeded rows as insights and keeps the banner silent while the settings are off", async () => {
    await participant({ insightsRecords: true });

    const insights = await send("GET", "/insights");
    expect(insights.status).toBe(200);
    const body = insights.body as unknown as Insights;
    expect(body.sufficient).toBe(true);
    expect(body.riskEvents).toBe(3);
    expect(body.peakHours).toEqual([{ hour: 20, events: 3 }]);
    expect(body.topTrigger?.mentions).toBe(3);
    expect(body.topTrigger?.title).toBeTruthy();
    // The setting is off, so no reminder time is derived at all (D47).
    expect(body.riskReminder).toBeNull();

    const off = await send("GET", "/reminders");
    expect(off.body).toEqual({ today: body.today, reminders: [] } satisfies ReminderList);

    // Turning the risk reminder on gives it a wall-clock time; whether it is DUE now depends on the
    // real clock, so the wiring test only holds it to the shape here (the rules themselves are
    // asserted with a pinned clock in insights.test.ts).
    const saved = await send("PUT", "/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: false,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      riskReminder: true,
      checkInReminder: false,
    } satisfies ReminderSettings);

    const on = await send("GET", "/insights");
    expect((on.body as unknown as Insights).riskReminder).toBe("19:30");

    const due = await send("GET", "/reminders");
    expect(due.status).toBe(200);
    for (const item of (due.body as unknown as ReminderList).reminders) {
      expect(item.kind).toBe("riskWindow");
      expect(item.from).toBe("19:30");
      expect(item.until).toBe("21:00");
    }
  });

  it("a PUT held across a sign-out and another participant's sign-in changes neither account (GPT on #43)", async () => {
    await participant({});
    const encoder = new TextEncoder();
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"riskReminder":true,'));
        finish = () => {
          controller.enqueue(encoder.encode('"checkInReminder":true}'));
          controller.close();
        };
      },
    });
    // The wired mock's CSRF token is the same for every session, so only binding the request to
    // the session that started it keeps the old request off the new account.
    const held = fetch(url("/participant/reminder-settings"), {
      method: "PUT",
      headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The first participant signs out; a second one starts as a guest, registers and verifies.
    expect((await send("POST", "/auth/logout")).status).toBe(204);
    expect((await fetch(url("/auth/participant/guest"), { method: "POST" })).status).toBe(201);
    const current = await send("GET", "/consents/current");
    for (const consent of current.body as unknown as {
      consentKey: string;
      textVersion: string;
    }[]) {
      expect((await send("POST", "/consents", { ...consent, accepted: true })).status).toBe(201);
    }
    expect(
      (
        await send("POST", "/auth/participant/register", {
          email: "second.participant@example.invalid",
          password: "a sufficiently long password",
        })
      ).status,
    ).toBe(202);
    expect((await send("POST", "/auth/participant/verify", { code: "123456" })).status).toBe(200);

    finish();
    expect((await held).status).toBe(401);
    expect((await send("GET", "/participant/reminder-settings")).body).toEqual({
      riskReminder: false,
      checkInReminder: false,
    });
    expect((await send("POST", "/auth/logout")).status).toBe(204);
    expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
    expect((await send("GET", "/participant/reminder-settings")).body).toEqual({
      riskReminder: false,
      checkInReminder: false,
    });
  });

  it("a PUT held across a sign-out and sign-in to the SAME account cannot overwrite the newer setting (GPT on #43)", async () => {
    await participant({});
    const encoder = new TextEncoder();
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"riskReminder":true,'));
        finish = () => {
          controller.enqueue(encoder.encode('"checkInReminder":true}'));
          controller.close();
        };
      },
    });
    const held = fetch(url("/participant/reminder-settings"), {
      method: "PUT",
      headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Same participant, new session: sign out, sign back in, save a newer setting.
    expect((await send("POST", "/auth/logout")).status).toBe(204);
    expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
    const newer = { riskReminder: false, checkInReminder: true } satisfies ReminderSettings;
    expect((await send("PUT", "/participant/reminder-settings", newer)).status).toBe(200);

    finish();
    expect((await held).status).toBe(401);
    expect((await send("GET", "/participant/reminder-settings")).body).toEqual(newer);
  });

  it("is not registered when the participant surface is off (the review build)", async () => {
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: false }),
    );
    // No participant route exists: the mock answers nothing for it, so the fetch fails as an
    // unhandled request rather than pretending the surface is there.
    await expect(send("GET", "/insights")).rejects.toThrow();
  });
});
