import { createParamDecorator, ExecutionContext, Injectable, CanActivate } from "@nestjs/common";
import type { Request } from "express";
import type { Permission, Role } from "../common/permissions";
import { ProblemError } from "../common/problem";

export interface AuthContext {
  accountId: string;
  subjectId: string;
  sessionId: string;
  roles: Role[];
  permissions: Permission[];
  /** NULL for a guest participant account (D37): a guest has no email at all. */
  email: string | null;
  name: string;
  pendingConsents: string[];
  /** A guest participant account (D37): no email, no password. */
  guest: boolean;
  /**
   * The account's email is verified (D37). True for staff (invite-verified) and for participants
   * who completed the email-code verification; false only for a guest. Participant results are
   * returned only when true.
   */
  emailVerified: boolean;
}

export const AUTH = "MASAHA_AUTH_CONTEXT";

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const req = ctx.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    if (!req.auth) throw ProblemError.unauthorized();
    return req.auth;
  },
);

/** Guard on the permission, never on the role (ARENA-001 4). */
@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    if (!req.auth) throw ProblemError.unauthorized();
    return true;
  }
}
