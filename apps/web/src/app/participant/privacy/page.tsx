"use client";

import type { Me } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { PrivacyScreen } from "@/components/participant/PrivacyScreen";
import { PageHeader } from "@/components/participant/PageHeader";
import { t } from "@/lib/copy";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Download my data / delete my account (ARENA-012a, contract 0.15.1-draft). Reachable while
 * consents are pending and during a referral: neither operation has a consent or referral check.
 */
export default function PrivacyPage() {
  return (
    <ParticipantSurface>
      <PrivacyGate />
    </ParticipantSurface>
  );
}

function PrivacyGate() {
  const state = useParticipantSession();
  return (
    <ParticipantGate state={state} allowPendingConsents>
      {(me) => <Privacy me={me} pending={state.status === "consents"} />}
    </ParticipantGate>
  );
}

function Privacy({ me, pending }: { me: Me; pending: boolean }) {
  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("privacy.title")}
        intro={t("privacy.intro")}
        image="/images/breathing-still.webp"
        experimental={false}
      >
        {pending ? (
          <p className="text-body text-ink2" data-testid="privacy-pending">
            {t("privacy.pendingNotice")}
          </p>
        ) : null}
      </PageHeader>
      <PrivacyScreen me={me} />
    </ParticipantShell>
  );
}
