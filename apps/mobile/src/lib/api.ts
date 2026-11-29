import { getState, setState, transitionAccount } from "./store";
import { deviceLock } from "./lock";
import { createClient, CSRF_COOKIE, type FetchLike } from "@masaha/contracts";
import { Platform } from "react-native";

const baseUrl = process.env.EXPO_PUBLIC_API_URL ?? "/api";
const cookies = new Map<string, string>();

let authSequence = 0;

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
  const opensSession =
    init?.method === "POST" && /\/(auth\/login|invites\/[^/]+\/accept)$/.test(input);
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
  if (getState().me && response.status === 401) {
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
        if (native && opensSession) saveIssuedCookies(response);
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
export const api = createClient({ baseUrl, fetch: withSession, csrfToken });

export function endAccount() {
  clearSession();
  deviceLock.reset();
  transitionAccount(null);
}
