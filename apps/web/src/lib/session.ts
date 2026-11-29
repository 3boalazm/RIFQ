"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, api, isConsentGate, requestProblem, type Me, type Problem } from "@/lib/api";

export type SessionState =
  | { status: "loading" }
  | { status: "unauthenticated" }
  | { status: "consents"; me: Me | null }
  | { status: "ready"; me: Me }
  | { status: "error"; problem: Problem | null; retry?: () => void };

/**
 * Loads `/me` once and classifies the three states the screens care about:
 * no session (401), consents pending (the API gates everything with
 * 409 CONSENT_VERSION_STALE), and ready. Never trusts a role — `permissions` comes from the server.
 */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: "loading" });

  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => {
    setState({ status: "loading" });
    setRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await api.auth.me();
        if (cancelled) return;
        setState(
          me.pendingConsents.length > 0 ? { status: "consents", me } : { status: "ready", me },
        );
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setState({ status: "unauthenticated" });
          return;
        }
        if (isConsentGate(error)) {
          // The gate fired before we could read /me; the consent screen re-reads the texts itself.
          setState({ status: "consents", me: null });
          return;
        }
        setState({ status: "error", problem: requestProblem(error), retry });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [revision, retry]);

  return state;
}
