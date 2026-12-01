import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { ReminderSettingsCard } from "../ReminderSettingsCard";

/**
 * Push reminders (contract 0.18.0-draft, D64): the device row appears only where pushes can
 * arrive, asks for permission only when turned on, and sends the server nothing but the
 * subscription's endpoint and keys.
 */
const KEY = "B" + "A".repeat(86);
const ENDPOINT = "https://push.example.invalid/device-1";

function fakeDevice(subscribed = false) {
  let current: {
    endpoint: string;
    toJSON: () => unknown;
    unsubscribe: () => Promise<boolean>;
  } | null = null;
  const make = () => ({
    endpoint: ENDPOINT,
    toJSON: () => ({
      endpoint: ENDPOINT,
      expirationTime: null,
      keys: { p256dh: KEY, auth: "A".repeat(22) },
    }),
    unsubscribe: vi.fn(async () => {
      current = null;
      return true;
    }),
  });
  if (subscribed) current = make();
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => (current = make())),
  };
  Object.defineProperty(window, "PushManager", {
    value: function PushManager() {},
    configurable: true,
  });
  Object.defineProperty(navigator, "serviceWorker", {
    value: { getRegistration: vi.fn(async () => ({ pushManager })) },
    configurable: true,
  });
  return pushManager;
}

function fakeNotification(permission: NotificationPermission) {
  const requestPermission = vi.fn(async () => permission);
  Object.defineProperty(window, "Notification", {
    value: { requestPermission },
    configurable: true,
  });
  return requestPermission;
}

function serve(pushKey: "ok" | "unavailable" = "ok") {
  const calls: { path: string; method?: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(
    async (path: string, init?: { method?: string; body?: unknown }) => {
      calls.push({ path, method: init?.method, body: init?.body });
      if (path === "/participant/reminder-settings")
        return { riskReminder: false, checkInReminder: true };
      if (path === "/participant/push/key") {
        if (pushKey === "unavailable")
          throw new ApiError(503, {
            type: "about:blank",
            title: "t",
            status: 503,
            code: "PUSH_UNAVAILABLE",
          } as never);
        return { publicKey: KEY };
      }
      return undefined;
    },
  );
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of ["PushManager", "Notification"])
    delete (window as unknown as Record<string, unknown>)[name];
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe("reminders as a push on this device", () => {
  it("is not offered where pushes cannot arrive (no service worker, as in a mock build)", async () => {
    serve();
    render(<ReminderSettingsCard />);
    await screen.findByTestId("reminder-checkin");
    expect(screen.queryByTestId("reminder-push")).toBeNull();
  });

  it("is not offered when the server has no push key", async () => {
    fakeDevice();
    fakeNotification("granted");
    serve("unavailable");
    render(<ReminderSettingsCard />);
    await screen.findByTestId("reminder-checkin");
    await waitFor(() => expect(api.request).toHaveBeenCalledWith("/participant/push/key"));
    expect(screen.queryByTestId("reminder-push")).toBeNull();
  });

  it("asks for permission only when turned on, then sends the endpoint and keys and nothing else", async () => {
    const pushManager = fakeDevice();
    const requestPermission = fakeNotification("granted");
    const calls = serve();
    render(<ReminderSettingsCard />);
    const toggle = await screen.findByTestId("reminder-push-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(requestPermission).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    const put = calls.find((call) => call.path === "/participant/push/subscription");
    expect(put).toEqual({
      path: "/participant/push/subscription",
      method: "PUT",
      body: { endpoint: ENDPOINT, keys: { p256dh: KEY, auth: "A".repeat(22) } },
    });

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(calls.at(-1)).toEqual({
      path: "/participant/push/subscription",
      method: "DELETE",
      body: { endpoint: ENDPOINT },
    });
  });

  it("says how to allow notifications when the browser refuses, and sends nothing", async () => {
    const pushManager = fakeDevice();
    fakeNotification("denied");
    const calls = serve();
    render(<ReminderSettingsCard />);
    fireEvent.click(await screen.findByTestId("reminder-push-switch"));
    expect(await screen.findByText(/لا يسمح بالإشعارات/)).toBeTruthy();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(calls.some((call) => call.path === "/participant/push/subscription")).toBe(false);
  });

  it("shows an existing subscription as on", async () => {
    fakeDevice(true);
    fakeNotification("granted");
    serve();
    render(<ReminderSettingsCard />);
    const toggle = await screen.findByTestId("reminder-push-switch");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });
});
