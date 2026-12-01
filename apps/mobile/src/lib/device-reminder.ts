import * as SecureStore from "expo-secure-store";

/**
 * The personal reminder of the emergency tools lives on this device only (ADR-006): no request
 * carries it, and no API operation accepts or returns its text.
 *
 * Stored in the platform's secure storage (iOS Keychain, Android Keystore-backed storage) through
 * `expo-secure-store` (D62), so it survives an app restart. It is readable only while the device is
 * unlocked and never leaves this device in a backup. The record is bound to the identity that wrote
 * it (account id, a guest's included); a read by any other identity deletes it and returns nothing,
 * so one person's reminder is never shown to the next. Sign-out deletes it.
 */
const KEY = "rifq.personal-reminder";
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The reminder `owner` saved on this device, or "". Another owner's record is deleted. */
export async function readDeviceReminder(owner: string): Promise<string> {
  let raw: string | null = null;
  try {
    raw = await SecureStore.getItemAsync(KEY, OPTIONS);
  } catch {
    return "";
  }
  if (!raw) return "";
  try {
    const stored = JSON.parse(raw) as { owner?: unknown; text?: unknown };
    if (stored.owner === owner && typeof stored.text === "string") return stored.text;
  } catch {
    // An unreadable record is treated like another person's: removed.
  }
  await clearDeviceReminder();
  return "";
}

/** Saves the reminder for `owner`; an empty text removes it. */
export async function saveDeviceReminder(owner: string, text: string): Promise<void> {
  if (!text.trim()) {
    await clearDeviceReminder();
    return;
  }
  await SecureStore.setItemAsync(KEY, JSON.stringify({ owner, text }), OPTIONS);
}

/** Called when the account ends (sign-out, expired session, another account). */
export async function clearDeviceReminder(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY, OPTIONS);
  } catch {
    // Nothing stored, or the store is unavailable: there is nothing left to remove.
  }
}
