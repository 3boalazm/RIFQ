import type { NextFunction, Request, Response } from "express";
import type { DeletionReconciler } from "./reconciler";

/**
 * The READINESS GATE (contract 0.15.1-draft): while the deletion ledger is being reconciled,
 * every request except /api/health/* answers 503 SERVICE_NOT_READY — BEFORE every other gate
 * (the shared reads, session, CSRF, surface, body, limits) — and changes nothing. Registered
 * first, ahead of the shared-report handler and the session middleware.
 */
export function readinessGate(reconciler: () => DeletionReconciler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path.startsWith("/api/health/") || reconciler().ready) return next();
    res.setHeader("Cache-Control", "no-store");
    if (req.path.startsWith("/api/shared/")) res.setHeader("Referrer-Policy", "no-referrer");
    res.status(503).type("application/problem+json").send({
      type: "about:blank",
      title: "service not ready",
      status: 503,
      code: "SERVICE_NOT_READY",
      detail: "Try again shortly.",
    });
  };
}
