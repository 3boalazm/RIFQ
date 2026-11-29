import { CanActivate, ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { Permission } from "../common/permissions";
import { ProblemError } from "../common/problem";
import type { AuthContext } from "./auth-context";

export const REQUIRE_PERMISSION = "masaha:require-permission";
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRE_PERMISSION, permission);

/**
 * Explicit disjunction for read scopes the contract grants to two independent permissions
 * (e.g. `GET /review/comments`: review.comment for own comments, content.approve for all).
 * Still never derives one permission from another — the accepted list is written out here.
 */
export const REQUIRE_ANY_PERMISSION = "masaha:require-any-permission";
export const RequireAnyPermission = (...permissions: Permission[]) =>
  SetMetadata(REQUIRE_ANY_PERMISSION, permissions);

/**
 * Enforces one explicit permission. A route that needs two independent permissions must list
 * them with two guards (never derive one from another — D25-2).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const any = this.reflector.getAllAndOverride<Permission[] | undefined>(REQUIRE_ANY_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    const needed =
      this.reflector.getAllAndOverride<Permission | undefined>(REQUIRE_PERMISSION, [
        context.getHandler(),
        context.getClass(),
      ]) ?? any?.[0];
    if (!needed) return true;
    const req = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const auth = req.auth;
    if (!auth) throw ProblemError.unauthorized();
    const accepted = any ?? [needed];
    if (!accepted.some((permission) => auth.permissions.includes(permission))) {
      throw ProblemError.forbidden("PERMISSION_DENIED");
    }
    return true;
  }
}
