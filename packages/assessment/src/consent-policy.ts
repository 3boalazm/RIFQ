/**
 * Consent enforcement (review finding 3).
 *
 * A consent row is keyed by `(accountId, consentKey, textVersion)`, so checking the *key* alone
 * lets an acceptance of an older wording unlock protected routes after the wording changes. One
 * version-aware check is used by the middleware, login and `/me`, so all three answer the same way:
 *
 *  - the set of required keys comes from the caller's roles;
 *  - the *current* text version of each key comes from the published version payload — the single
 *    place consent wording is versioned (`consents.definitions()`);
 *  - a key counts as accepted only when a row exists for that exact key **and** text version.
 *
 * A participant (D35) — an account with no staff role — is not a reviewer or an admin: its required
 * consents are the participant privacy notice, nothing else. Staff accounts (reviewer,
 * clinical_approver, admin, owner) keep their own sets unchanged. The `user` role entry is kept
 * for compatibility; `user` is NEVER_INVITABLE and no role row is ever written for it, so the
 * participant set is the only one that applies to a no-staff-role account.
 */
export interface ConsentDefinition {
  consentKey: string;
  textVersion: string;
  title: string;
  body: string;
  required: boolean;
}

/** Staff roles: `owner`, `admin`, `clinical_approver`, `reviewer`. Everything else is a participant. */
export const STAFF_ROLES = ["owner", "admin", "clinical_approver", "reviewer"] as const;

/** The consents a participant must accept before any participant operation is allowed. */
export const PARTICIPANT_REQUIRED_CONSENTS = ["participant_privacy_notice"] as const;

/** Which consent keys each role must accept before protected routes open. */
export const REQUIRED_CONSENTS = {
  reviewer: ["mock_data_notice", "reviewer_terms"],
  clinical_approver: ["mock_data_notice", "reviewer_terms", "clinical_review_terms"],
  admin: ["mock_data_notice", "admin_terms"],
  owner: [],
  user: ["mock_data_notice"],
};

/** A consent row, reduced to what the check needs. */
export interface ConsentRow {
  consentKey: string;
  textVersion: string;
  accepted: boolean;
}

/** A role with no permission would never open a protected route; the participant path uses it. */
export function isStaffRole(role: string): boolean {
  return (STAFF_ROLES as readonly string[]).includes(role);
}

export function requiredConsentKeys(roles: readonly string[]): string[] {
  // A participant is an account with no staff role (D35): it owes the privacy notice.
  if (!roles.some((role) => isStaffRole(role))) {
    return [...PARTICIPANT_REQUIRED_CONSENTS];
  }
  return [...new Set(roles.flatMap((role) => REQUIRED_CONSENTS[role as keyof typeof REQUIRED_CONSENTS] ?? []))];
}

/**
 * Keys still pending for this caller, in a stable order.
 *
 * `definitions` is the current wording. A required key with no definition in the published payload
 * is still pending: we cannot claim someone accepted wording we cannot show them.
 */
export function pendingConsentsFor(
  roles: readonly string[],
  accepted: readonly ConsentRow[],
  definitions: readonly ConsentDefinition[],
): string[] {
  const currentVersion = new Map(definitions.map((def) => [def.consentKey, def.textVersion]));
  const acceptedNow = new Set(
    accepted
      .filter((row) => row.accepted && currentVersion.get(row.consentKey) === row.textVersion)
      .map((row) => row.consentKey),
  );
  return requiredConsentKeys(roles).filter((key) => !acceptedNow.has(key));
}
