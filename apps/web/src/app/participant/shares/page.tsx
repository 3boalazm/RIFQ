"use client";

import type { Me } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { ShareList } from "@/components/participant/ShareManager";
import { PageHeader } from "@/components/participant/PageHeader";
import { t } from "@/lib/copy";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Share-link management (ARENA-011, contract 0.14.0-draft): list and revoke only. Reachable while
 * consents are pending — a live link must be revocable without accepting a new notice first — so
 * the gate does not redirect this page to `/consents` for a participant account.
 */
export default function SharesPage() {
  return (
    <ParticipantSurface>
      <SharesGate />
    </ParticipantSurface>
  );
}

function SharesGate() {
  const state = useParticipantSession();
  return (
    <ParticipantGate state={state} allowPendingConsents>
      {(me) => <SharesScreen me={me} pending={state.status === "consents"} />}
    </ParticipantGate>
  );
}

function SharesScreen({ me, pending }: { me: Me; pending: boolean }) {
  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("report.shares.manage")}
        intro={t("shares.intro")}
        image="/images/insights-blur.webp"
        experimental={false}
      >
        {pending && (
          <p className="text-body text-ink2" data-testid="shares-pending">
            {t("report.shares.pendingNotice")}
          </p>
        )}
      </PageHeader>
      <ShareList />
    </ParticipantShell>
  );
}
