"use client";

import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { EmergencyScreen } from "@/components/participant/EmergencyScreen";
import { useParticipantSession } from "@/lib/participant-session";

export default function EmergencyPage() {
  return (
    <ParticipantSurface>
      <EmergencyGate />
    </ParticipantSurface>
  );
}
function EmergencyGate() {
  const state = useParticipantSession();
  return (
    <ParticipantGate state={state}>
      {(me) => <EmergencyScreen key={me.accountId} me={me} />}
    </ParticipantGate>
  );
}
