"use client";

import { useParticipantSession } from "@/lib/participant-session";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { ParticipantRegistration } from "@/components/participant/ParticipantRegistration";

export default function ParticipantRegistrationPage() {
  return (
    <ParticipantSurface>
      <RegistrationGate />
    </ParticipantSurface>
  );
}

function RegistrationGate() {
  const state = useParticipantSession();
  return (
    <ParticipantGate state={state}>
      {(me) => (
        <ParticipantShell me={me}>
          <ParticipantRegistration />
        </ParticipantShell>
      )}
    </ParticipantGate>
  );
}
