import type { Me } from "@masaha/contracts";

/**
 * Which of the app's two surfaces an account belongs to. The reviewer screens and the participant
 * screens never cross (D35): a staff account has no participant path, and a participant never
 * reaches a review screen. The server re-checks every call; this only picks the route.
 */
const STAFF_ROLES: readonly string[] = ["owner", "admin", "clinical_approver", "reviewer"];

/** Participants are accounts with no staff role (contract 005 block rules). */
export function isParticipantAccount(me: Me | null | undefined): boolean {
  return Boolean(me) && !(me?.roles ?? []).some((role) => STAFF_ROLES.includes(role));
}

export const PARTICIPANT_HOME = "/participant";
export const PARTICIPANT_CONSENTS = "/participant/consents";

/** The first screen of the account's own surface: its pending consents, otherwise its home. */
export function entryRoute(me: Me): string {
  if (isParticipantAccount(me))
    return me.pendingConsents.length > 0 ? PARTICIPANT_CONSENTS : PARTICIPANT_HOME;
  return me.pendingConsents.length > 0 ? "/consents" : "/home";
}
