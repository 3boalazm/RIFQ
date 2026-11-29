import { Injectable } from "@nestjs/common";

/**
 * Small in-process fixed-window limiter for unauthenticated endpoints (login, invite accept).
 * A single API container serves the review build (deploy/compose.yaml), so memory is sufficient;
 * a shared store is needed only when the api is scaled out.
 */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  /** Returns true when the call is allowed. */
  take(key: string, windowMs: number, max: number, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (entry.count >= max) return false;
    entry.count += 1;
    return true;
  }

  reset(): void {
    this.hits.clear();
  }
}
