import { useSyncExternalStore } from "react";

export function createLock() {
  let pin: string | undefined;
  let state = { configured: false, locked: true, obscured: false };
  const listeners = new Set<() => void>();
  function update(patch: Partial<typeof state>) {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    configure(value: string, confirmation: string) {
      if (state.obscured || pin || !/^\d{6}$/.test(value) || value !== confirmation) return false;
      pin = value;
      update({ configured: true, locked: false });
      return true;
    },
    unlock(value: string) {
      if (state.obscured || !pin || pin !== value) return false;
      update({ locked: false });
      return true;
    },
    setAppActive(active: boolean) {
      update(active ? { obscured: false } : { obscured: true, locked: true });
    },
    lock() {
      update({ locked: true });
    },
    reset() {
      pin = undefined;
      update({ configured: false, locked: true });
    },
  };
}

// This PIN protects the in-memory reviewer session. It is never persisted or sent to the API.
export const deviceLock = createLock();
export function useLock() {
  return useSyncExternalStore(deviceLock.subscribe, deviceLock.getSnapshot);
}
