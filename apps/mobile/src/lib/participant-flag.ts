/**
 * Whether this build offers the participant surface («ابدأ التجربة»), like the web's
 * NEXT_PUBLIC_PARTICIPANT_SURFACE (D62). Off unless the build sets EXPO_PUBLIC_PARTICIPANT_SURFACE=on:
 * the review build ships without a guest entry, and the server still refuses every participant call
 * with 403 PARTICIPANT_SURFACE_DISABLED when its own switch is off.
 */
export function participantSurfaceEnabled(): boolean {
  return process.env.EXPO_PUBLIC_PARTICIPANT_SURFACE === "on";
}
