"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { Me } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, Loading } from "@/components/ui/Fields";
import { SessionExpired, RequestFailure } from "@/components/shell/ScreenState";
import { consentsPath, isParticipantAccount, PARTICIPANT_SURFACE_ENABLED } from "@/lib/participant";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import type { ParticipantSession } from "@/lib/participant-session";

/**
 * The participant screens' shared states.
 *
 * Every state here is reachable with the server refusing, not by the client guessing: the surface is
 * off in the review build (`NEXT_PUBLIC_PARTICIPANT_SURFACE`, or 403 PARTICIPANT_SURFACE_DISABLED),
 * the account is staff (403 PARTICIPANT_ONLY), the answer to the age gate was under 18 (403
 * UNDER_18), the attempt is closed (409 ATTEMPT_CLOSED) or submitted (409 ATTEMPT_SUBMITTED).
 * Each one says only what is true and offers the single next step that exists.
 */
/**
 * The build-flag gate. When `NEXT_PUBLIC_PARTICIPANT_SURFACE` is not `on` — the review image — the
 * participant screens render this state and their own components never mount, so not a single
 * participant request is made (addendum 7). The server's 403 PARTICIPANT_SURFACE_DISABLED is the
 * second, authoritative lock and is handled by `ParticipantGate`.
 */
export function ParticipantSurface({ children }: { children: React.ReactNode }) {
  if (!PARTICIPANT_SURFACE_ENABLED) return <SurfaceUnavailable />;
  return <>{children}</>;
}

export function SurfaceUnavailable() {
  return (
    <ParticipantShell me={null}>
      <div data-testid="participant-unavailable">
        <EmptyState
          title={t("participant.unavailable.title")}
          body={t("participant.unavailable.body")}
        />
      </div>
    </ParticipantShell>
  );
}

export function StaffAccount() {
  return (
    <ParticipantShell me={null}>
      <Card data-testid="participant-staff" className="mx-auto max-w-reading">
        <h1 className="text-h2 font-semibold">{t("participant.staff.title")}</h1>
        <p className="mt-2 text-body text-ink2">{t("participant.staff.body")}</p>
      </Card>
    </ParticipantShell>
  );
}

/** Under 18 → stop. The gate call stored nothing on the server (AGENTS §7). */
export function Under18Stop() {
  return (
    <ParticipantShell me={null}>
      <Card data-testid="participant-under18" className="mx-auto max-w-reading">
        <h1 className="text-h2 font-semibold">{t("participant.under18.title")}</h1>
        <p className="mt-2 text-body text-ink2">{t("participant.under18.body")}</p>
      </Card>
    </ParticipantShell>
  );
}

/** 409 ATTEMPT_CLOSED: the attempt accepts nothing; the only path is a new one. */
export function AttemptClosed({ onNew }: { onNew: () => void }) {
  return (
    <Card data-testid="participant-closed" className="mx-auto max-w-reading">
      <h1 className="text-h2 font-semibold">{t("participant.attempt.closed.title")}</h1>
      <p className="mt-2 text-body text-ink2">{t("participant.attempt.closed.body")}</p>
      <div className="mt-4">
        <Button onClick={onNew}>{t("participant.attempt.closed.action")}</Button>
      </div>
    </Card>
  );
}

/** The consent screen must come first and then bring the participant back here (D35). */
function ConsentRedirect({ next }: { next: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(consentsPath(next));
  }, [router, next]);
  return <Loading label={t("consents.pending")} />;
}

/**
 * Renders the participant screen, or the state that replaces it. The order is the server's order,
 * so what the screen shows is what the API would decide.
 */
export function ParticipantGate({
  state,
  children,
  allowPendingConsents = false,
}: {
  state: ParticipantSession;
  children: (me: Me) => React.ReactNode;
  /**
   * Render the page for a participant account whose consents are pending instead of redirecting
   * to `/consents` (ARENA-011: share links must stay revocable). Staff are still refused, and a
   * session whose `/me` could not be read still goes to the notice.
   */
  allowPendingConsents?: boolean;
}) {
  if (allowPendingConsents && state.status === "consents" && state.me && isParticipantAccount(state.me)) {
    return <>{children(state.me)}</>;
  }
  switch (state.status) {
    case "unavailable":
      return <SurfaceUnavailable />;
    case "loading":
      return (
        <ParticipantShell me={null}>
          <Loading label={t("common.loading")} />
        </ParticipantShell>
      );
    case "unauthenticated":
      return (
        <ParticipantShell me={null}>
          <SessionExpired />
        </ParticipantShell>
      );
    case "consents":
      return (
        <ParticipantShell me={state.me}>
          <ConsentRedirect next={state.next} />
        </ParticipantShell>
      );
    case "staff":
      return <StaffAccount />;
    case "error":
      return (
        <ParticipantShell me={null}>
          <RequestFailure problem={state.problem} onRetry={state.retry} redirectForConsent={false} />
        </ParticipantShell>
      );
    case "ready":
      return <>{children(state.me)}</>;
  }
}

/** The participant's own "start over" link for the closed / submitted attempts. */
export function StartNewAttemptLink({ label }: { label: string }) {
  return (
    <Link
      href="/participant"
      className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
    >
      {label}
    </Link>
  );
}
