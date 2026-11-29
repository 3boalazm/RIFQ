"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Me, Problem } from "@masaha/contracts";
import { useSession } from "@/lib/session";
import { requestProblem } from "@/lib/api";
import {
  isParticipantAccount,
  PARTICIPANT_SURFACE_ENABLED,
  participantApi,
} from "@/lib/participant";

/**
 * The state a participant screen starts from.
 *
 * Order matters and mirrors the server (contract 005 block rules): the review build has no
 * participant surface at all, then the session (401), then the staff-account refusal
 * (`PARTICIPANT_ONLY`), then the privacy notice (the API gates every participant operation with
 * 409 CONSENT_VERSION_STALE until it is accepted, D35). The server checks the role *before* the
 * consents for the same reason: a staff account has no notice to accept on this surface, so sending
 * it to `/consents` is both wrong and a loop. Nothing here authorises anything — it only picks the
 * screen; the server re-checks every call.
 */
export type ParticipantSession =
  | { status: "unavailable" }
  | { status: "loading" }
  | { status: "unauthenticated" }
  | { status: "consents"; me: Me | null; next: string }
  | { status: "staff"; me: Me }
  | { status: "error"; problem: Problem | null; retry: () => void }
  | { status: "ready"; me: Me };

export function useParticipantSession(): ParticipantSession {
  const session = useSession();
  const pathname = usePathname();
  const here = pathname && pathname.startsWith("/participant") ? pathname : "/participant";
  const [guest, setGuest] = useState<{ me: Me } | { problem: Problem } | null>(null);
  const [bootRevision, setBootRevision] = useState(0);
  const bootStarted = useRef(false);

  useEffect(() => {
    if (!PARTICIPANT_SURFACE_ENABLED || session.status !== "unauthenticated" || bootStarted.current)
      return;
    bootStarted.current = true;
    void participantApi.startGuestSession().then(
      (me) => setGuest({ me }),
      (cause) => setGuest({ problem: requestProblem(cause) }),
    );
  }, [session.status, bootRevision]);

  if (!PARTICIPANT_SURFACE_ENABLED) return { status: "unavailable" };
  if (session.status === "unauthenticated") {
    if (!guest) return { status: "loading" };
    if ("problem" in guest)
      return {
        status: "error",
        problem: guest.problem,
        retry: () => {
          bootStarted.current = false;
          setGuest(null);
          setBootRevision((revision) => revision + 1);
        },
      };
    return guest.me.pendingConsents.length > 0
      ? { status: "consents", me: guest.me, next: here }
      : { status: "ready", me: guest.me };
  }
  switch (session.status) {
    case "loading":
      return { status: "loading" };
    case "consents":
      // The role is checked whenever `/me` was readable — including with consents pending. A staff
      // account must get `PARTICIPANT_ONLY`, never the notice screen: the API refuses it before the
      // consent check, and `/consents` is a dead end for it (D36 review, finding 1). Only the case
      // where the gate fired before `/me` could be read (`me: null`) falls through to the notice.
      if (session.me && !isParticipantAccount(session.me)) {
        return { status: "staff", me: session.me };
      }
      return { status: "consents", me: session.me, next: here };
    case "error":
      return {
        status: "error",
        problem: session.problem,
        retry: session.retry ?? (() => undefined),
      };
    case "ready":
      return isParticipantAccount(session.me)
        ? { status: "ready", me: session.me }
        : { status: "staff", me: session.me };
  }
}
