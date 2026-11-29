/**
 * The one rule for "is this session live" (ARENA-012b), used by the session resolution AND every
 * re-check under the account lock: not revoked, before its absolute expiry, and used within the idle
 * window (idle_expires_at, which SessionService.resolve slides forward and never past expires_at).
 */
export interface SessionTimes {
  revokedAt: Date | null;
  expiresAt: Date;
  idleExpiresAt: Date;
}

export const SESSION_LIVENESS_SELECT = {
  revokedAt: true,
  expiresAt: true,
  idleExpiresAt: true,
} as const;

export function sessionIsLive<T extends SessionTimes>(
  session: T | null,
  now: Date = new Date(),
): session is T {
  return (
    session !== null &&
    session.revokedAt === null &&
    session.expiresAt.getTime() > now.getTime() &&
    session.idleExpiresAt.getTime() > now.getTime()
  );
}

/** The idle deadline for a session used at `now`: the idle window, capped by the absolute expiry. */
export function idleDeadline(now: number, idleMinutes: number, expiresAt: Date): Date {
  return new Date(Math.min(now + idleMinutes * 60_000, expiresAt.getTime()));
}
