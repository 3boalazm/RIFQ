/**
 * The personal reminder of the emergency tools lives on this device only (ADR-006): no request
 * carries it, and no API operation accepts or returns its text.
 *
 * `expo-secure-store` is not a dependency of this app yet, so the text is held in memory for the
 * running app only: it is gone when the app is closed, and sign-out deletes it. The record is bound
 * to the identity that wrote it (account id, a guest's included); a read by any other identity
 * deletes it and returns nothing, so one person's reminder is never shown to the next.
 */
let stored: { owner: string; text: string } | null = null;

/** The reminder `owner` wrote in this run of the app, or "". Another owner's record is deleted. */
export function readDeviceReminder(owner: string): string {
  if (stored && stored.owner !== owner) stored = null;
  return stored?.text ?? "";
}

export function saveDeviceReminder(owner: string, text: string): void {
  stored = text.trim() ? { owner, text } : null;
}

/** Called when the account ends (sign-out, expired session, another account). */
export function clearDeviceReminder(): void {
  stored = null;
}
