import type { Attempt, CaseResult, Me } from "@masaha/contracts";

/**
 * In-memory app state for the review build: the signed-in account, the assessment attempt pinned
 * at start, and its result. Nothing here is persisted to the device in 011 (secure storage and the
 * hard-delete path arrive with ticket 007); the server remains the source of truth.
 *
 * The participant screens keep what they read in their own component state and re-read it from the
 * API on every visit, so nothing clinical of a participant is held here either.
 */
export interface AppState {
  me: Me | null;
  epoch: number;
  consentRecovery: boolean;
  attempt: Attempt | null;
  result: CaseResult | null;
}

let state: AppState = { me: null, attempt: null, result: null, epoch: 0, consentRecovery: false };
const listeners = new Set<(next: AppState) => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener(state);
}

export function subscribe(listener: (next: AppState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only. */
export function resetStore(): void {
  state = { me: null, attempt: null, result: null, epoch: 0, consentRecovery: false };
  listeners.clear();
}

export function transitionAccount(me: Me | null): void {
  setState({ me, attempt: null, result: null, epoch: state.epoch + 1, consentRecovery: false });
}

/**
 * Stale-session guard for screens: taken before an await, it answers afterwards whether the account
 * that started the work is still the signed-in one. The transport already drops a response for a
 * previous account; a screen checks this before it navigates or keeps what it read.
 */
export function accountGuard(): () => boolean {
  const { epoch } = state;
  return () => epoch === state.epoch;
}
