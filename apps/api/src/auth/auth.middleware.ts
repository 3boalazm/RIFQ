import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { SessionService } from "./session.service";
import { ProblemError } from "../common/problem";

/**
 * Attaches the caller to the request. Enforces the CSRF double-submit header on mutating requests
 * and rejects every authenticated route but the consent pair until consents are accepted
 * (AT-01 step 2: consents come before any other screen).
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(private readonly sessions: SessionService) {}

  async use(req: Request & { auth?: unknown }, res: Response, next: NextFunction): Promise<void> {
    // The shared report reads take no session at all (contract 0.14.0-draft): never resolve or
    // CSRF-check a cookie that happens to come along. They are normally answered before this
    // middleware runs (`report/shared-report.ts`); this keeps that true if the order ever changes.
    if (req.path === "/api/shared/report" || req.path.startsWith("/api/shared/")) return next();
    const auth = await this.sessions.resolve(req);
    if (!auth) return next();

    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      // Bound to this session's stored token, not merely cookie-vs-header (finding 4).
      if (!(await this.sessions.checkCsrf(req, auth.sessionId))) {
        return next(ProblemError.forbidden("PERMISSION_DENIED"));
      }
    }

    // Paths reachable before consents are accepted. The participant self-assessment surface sits
    // here on purpose: it enforces the consent check itself, in the contract's order
    // (401 → PARTICIPANT_SURFACE_DISABLED → PARTICIPANT_ONLY → CONSENT_VERSION_STALE), so the
    // middleware would otherwise 409 a staff account or a disabled build before the surface check.
    // Login and the participant registration operations are not consent-gated either (contract
    // 0.9.0-draft, D37): a new guest has not accepted the privacy notice yet, and a stale notice on
    // the cookie's session must not stop someone signing in — the notice gates the 005 block only.
    const openPaths = [
      "/api/consents",
      "/api/auth/logout",
      "/api/auth/login",
      "/api/auth/participant",
      "/api/me",
      "/api/health",
      "/api/assessment",
      // Daily tracking (contract 0.10.0-draft) checks the notice itself, after the 403 gates.
      "/api/tracking",
      // Exercises, the emergency button and preferences (0.11.0-draft) too: their 403s come first.
      "/api/exercises",
      "/api/emergency",
      "/api/participant/preferences",
      // The library (0.12.0-draft): its 403s come first as well.
      "/api/library",
      // Insights, reminders and the reminder settings (0.13.0-draft): their 403s come first too.
      "/api/insights",
      "/api/reminders",
      "/api/participant/reminder-settings",
      // The therapist report and its shares (0.14.0-draft): their 403s come first, and listing and
      // revoking a share have no consent gate at all (the owner can always revoke a live link).
      "/api/participant/report",
      // The data export (0.15.0-draft) has no consent gate: a participant can always take their data.
      "/api/participant/data-export",
      // Account deletion (0.15.0-draft) has no consent gate either: a participant can always leave.
      "/api/participant/account/delete",
    ];
    if (
      auth.pendingConsents.length > 0 &&
      !openPaths.some((p) => req.path === p || req.path.startsWith(p + "/"))
    ) {
      // This route's contract requires a permission refusal before any attempt lookup, even
      // for accounts still missing consent. Eligible reviewers still hit the usual consent gate.
      if (
        req.method === "GET" &&
        /^\/api\/attempts\/[^/]+\/review-targets\/?$/i.test(req.path) &&
        !auth.permissions.includes("review.comment")
      ) {
        return next(ProblemError.forbidden("PERMISSION_DENIED"));
      }
      return next(ProblemError.consentsRequired());
    }

    req.auth = auth;
    next();
  }
}
