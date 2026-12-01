import { getState, setState, transitionAccount } from "./store";
import { deviceLock } from "./lock";
import { clearDeviceReminder } from "./device-reminder";
import { createClient, CSRF_COOKIE, type FetchLike } from "@masaha/contracts";
import { Platform } from "react-native";

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "/api";
const cookies = new Map<string, string>();

let authSequence = 0;

/**
 * The operations that answer with a session (cookie + CSRF token): sign-in, invite acceptance, a
 * guest participant session (D37) and the email verification, which rotates the session.
 */
const ISSUES_SESSION =
  /\/(auth\/login|auth\/participant\/guest|auth\/participant\/verify|invites\/[^/]+\/accept)$/;
/** Idempotent for a caller who already has a session: 200, nothing created, no new cookie. */
const GUEST_SESSION = /\/auth\/participant\/guest$/;
/** A 401 here is a wrong password, not a lost session: the current session is left as it was. */
const SIGN_IN = /\/auth\/login$/;

function saveIssuedCookies(response: Response) {
  const issued = new Map<string, string>();
  // A native response may combine Set-Cookie fields. Do not split the comma in Expires.
  for (const entry of response.headers.get("set-cookie")?.split(/,(?=\s*[^;,=\s]+=)/) ?? []) {
    const pair = entry.trim().split(";", 1)[0];
    if (!pair) continue;
    const index = pair.indexOf("=");
    const name = pair.slice(0, index);
    const value = pair.slice(index + 1);
    if (value && (name === "masaha_session" || name === CSRF_COOKIE)) issued.set(name, value);
  }
  if (!issued.has("masaha_session") || !issued.has(CSRF_COOKIE))
    throw new Error("Missing session cookies");
  cookies.clear();
  issued.forEach((value, name) => cookies.set(name, value));
}

export const withSession: FetchLike = async (input, init) => {
  const { epoch } = getState();
  const native = Platform.OS !== "web";
  const opensSession = init?.method === "POST" && ISSUES_SESSION.test(input);
  const auth = opensSession ? ++authSequence : undefined;
  const current = () => epoch === getState().epoch && (auth === undefined || auth === authSequence);
  const headers = { ...init?.headers };
  if (native && cookies.size) {
    headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  const response = await fetch(input, {
    ...init,
    headers,
    ...(native ? { credentials: "omit" } : {}),
  });
  if (!current()) throw new Error("Session changed");
  if (getState().me && response.status === 401 && !SIGN_IN.test(input)) {
    endAccount();
  } else if (getState().me && response.status === 409 && !input.endsWith("/me")) {
    const problem = await response
      .clone()
      .json()
      .catch(() => null);
    if (epoch !== getState().epoch) throw new Error("Session changed");
    if (problem?.code === "CONSENT_VERSION_STALE" && !getState().consentRecovery) {
      setState({ consentRecovery: true, attempt: null, result: null });
      try {
        const current = await api.auth.me();
        if (epoch === getState().epoch) setState({ me: current });
      } catch {
        // Stay on the consent gate; /me 401 is handled by this same transport.
      }
    }
  }
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    async text() {
      const body = await response.text();
      if (response.ok) {
        if (!current()) throw new Error("Session changed");
        // The guest operation answers 200 without a cookie when the caller's session is kept.
        const keepsSession =
          GUEST_SESSION.test(input) && response.status === 200 && cookies.size > 0;
        if (native && opensSession && !keepsSession) saveIssuedCookies(response);
      }
      return body;
    },
  };
};

export function csrfToken() {
  if (Platform.OS !== "web") return cookies.get(CSRF_COOKIE);
  return document.cookie
    .split("; ")
    .find((pair) => pair.startsWith(`${CSRF_COOKIE}=`))
    ?.slice(CSRF_COOKIE.length + 1);
}

export function clearSession() {
  cookies.clear();
}
export const api = createClient({ baseUrl: API_BASE_URL, fetch: withSession, csrfToken });

export function endAccount() {
  clearSession();
  deviceLock.reset();
  // The one thing kept on the device for a participant goes with the account (ADR-006).
  void clearDeviceReminder();
  transitionAccount(null);
}
