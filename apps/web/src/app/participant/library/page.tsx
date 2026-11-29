"use client";

import { LibraryScreen } from "@/components/participant/LibraryScreen";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { useParticipantSession } from "@/lib/participant-session";

export default function LibraryPage() {
  return (
    <ParticipantSurface>
      <LibraryGate />
    </ParticipantSurface>
  );
}

function LibraryGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <LibraryScreen me={me} />}</ParticipantGate>;
}
