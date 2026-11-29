/**
 * The participant surface's build-time switch — the whole flag, in one leaf module.
 *
 * `NEXT_PUBLIC_*` values are inlined by Next at build time, so this is a literal in the bundle: an
 * image built without `NEXT_PUBLIC_PARTICIPANT_SURFACE=on` contains `false` here, and both the
 * screens (`@/lib/participant`) and the mock's participant handlers (`@/lib/mock-browser`) read it.
 * It is off by default on purpose — the review build is the one the whole team opens, and it must
 * not carry the participant surface at all (addendum 7, D36 review of #22). The server's
 * `403 PARTICIPANT_SURFACE_DISABLED` is the second, authoritative lock.
 *
 * This module imports nothing, so reading the flag never pulls in the participant API.
 */
export const PARTICIPANT_SURFACE_ENABLED =
  process.env.NEXT_PUBLIC_PARTICIPANT_SURFACE === "on";
