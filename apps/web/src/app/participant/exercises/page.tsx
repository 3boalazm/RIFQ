"use client";

import { ExerciseScreen } from "@/components/participant/ExerciseScreen";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { useParticipantSession } from "@/lib/participant-session";

export default function ExercisesPage() {
  return (
    <ParticipantSurface>
      <ExerciseGate />
    </ParticipantSurface>
  );
}

function ExerciseGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <ExerciseScreen me={me} />}</ParticipantGate>;
}
