/**
 * Jest stand-in for expo-secure-store: the same async API over an in-memory map, so the tests can
 * read back what the app stored on "the device" (the native module is not available under Jest).
 */
const store = new Map<string, string>();

export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 6;
export type SecureStoreOptions = { keychainAccessible?: number };

export async function getItemAsync(key: string): Promise<string | null> {
  return store.has(key) ? store.get(key)! : null;
}
export async function setItemAsync(key: string, value: string): Promise<void> {
  store.set(key, value);
}
export async function deleteItemAsync(key: string): Promise<void> {
  store.delete(key);
}
export async function isAvailableAsync(): Promise<boolean> {
  return true;
}
/** Tests only: start a test with an empty device. */
export function __reset(): void {
  store.clear();
}
