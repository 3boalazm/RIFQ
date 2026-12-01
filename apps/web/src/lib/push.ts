import { ApiError, api } from "@/lib/api";

/**
 * Web Push for the two reminders (contract 0.18.0-draft, D64). The server sends a push with NO
 * payload; the service worker (public/sw.js) shows one fixed neutral notification. This module only
 * subscribes or unsubscribes this device; it never sends or stores anything else.
 *
 * Push needs the offline service worker, which real builds register and mock builds do not (MSW
 * owns that scope), so in a mock build `pushDevice()` answers null and no option is shown.
 */
export interface PushDevice {
  registration: ServiceWorkerRegistration;
  publicKey: string;
}

/** This device, when it can receive pushes and the server has a key; otherwise null. */
export async function pushDevice(): Promise<PushDevice | null> {
  if (typeof window === "undefined") return null;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
    return null;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (!registration) return null;
  try {
    const { publicKey } = await api.request<{ publicKey: string }>("/participant/push/key");
    return { registration, publicKey };
  } catch (cause) {
    // 503 PUSH_UNAVAILABLE: this server sends no pushes, so the option is not offered.
    if (cause instanceof ApiError) return null;
    throw cause;
  }
}

/** Whether this device is subscribed already (the browser keeps the subscription). */
export async function isSubscribed(device: PushDevice): Promise<boolean> {
  return Boolean(await device.registration.pushManager.getSubscription());
}

export type SubscribeOutcome = "subscribed" | "denied";

/**
 * Asks for notification permission (only now, when the person turned the option on), subscribes
 * the browser and gives the server the endpoint and keys. Nothing else is sent.
 */
export async function subscribe(device: PushDevice): Promise<SubscribeOutcome> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const subscription =
    (await device.registration.pushManager.getSubscription()) ??
    (await device.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(device.publicKey),
    }));
  const json = subscription.toJSON() as {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  await api.request("/participant/push/subscription", {
    method: "PUT" as never,
    body: {
      endpoint: json.endpoint,
      keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth },
    },
  });
  return "subscribed";
}

/** Removes this device on the server, then in the browser. */
export async function unsubscribe(device: PushDevice): Promise<void> {
  const subscription = await device.registration.pushManager.getSubscription();
  if (!subscription) return;
  await api.request("/participant/push/subscription", {
    method: "DELETE",
    body: { endpoint: subscription.endpoint },
  });
  await subscription.unsubscribe();
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded =
    value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}
