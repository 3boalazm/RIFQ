/**
 * Permission model — one role never implies another permission (D25-2, data-model §7).
 * Roles map to explicit permissions here and nowhere else.
 */
export type Role = "owner" | "admin" | "clinical_approver" | "reviewer" | "user";
export type Permission =
  | "review.comment"
  | "content.approve"
  | "content.publish"
  | "invite.manage"
  | "role.grant.clinical";

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  owner: [
    "role.grant.clinical",
    "invite.manage",
    "content.publish",
    "content.approve",
    "review.comment",
  ],
  admin: ["invite.manage", "content.publish"],
  clinical_approver: ["content.approve"],
  reviewer: ["review.comment"],
  user: [],
};

/** Invitable roles: `admin` may invite reviewers only; `owner` may also grant clinical roles. */
export const INVITABLE_BY_ROLE: Readonly<Record<Role, readonly Role[]>> = {
  owner: ["admin", "clinical_approver", "reviewer"],
  admin: ["reviewer"],
  clinical_approver: [],
  reviewer: [],
  user: [],
};

/** `user` is never invitable in the review build, and `owner` only exists via CLI (ARENA-001 4). */
export const NEVER_INVITABLE: readonly Role[] = ["owner", "user"];

/** Deterministic order keeps API responses stable (contract: permissions: Permission[]). */
export const PERMISSION_ORDER: readonly Permission[] = [
  "review.comment",
  "content.approve",
  "content.publish",
  "invite.manage",
  "role.grant.clinical",
];

/** The permissions a role *would* grant. Used when writing grants, never to authorise a request. */
export function permissionsFor(roles: readonly Role[]): Permission[] {
  const set = new Set<Permission>();
  for (const role of roles) for (const p of ROLE_PERMISSIONS[role] ?? []) set.add(p);
  return PERMISSION_ORDER.filter((p) => set.has(p));
}

/** A `RoleGrant` row, reduced to what authorization needs. */
export interface GrantRow {
  role: string;
  permission: string;
}

export interface EffectiveAccess {
  roles: Role[];
  permissions: Permission[];
}

/**
 * Authorization comes from the grant **rows**, never from the role name (review finding 1).
 *
 * Revoking one `role_grant` row for a role only works if we read the rows: rebuilding the set from
 * `ROLE_PERMISSIONS[role]` would hand the permission straight back as long as any other grant for
 * that role survived. The rows are the record of what an account may do; the map is only the
 * template used when the rows are created.
 */
export function accessFromGrants(grants: readonly GrantRow[]): EffectiveAccess {
  const known = new Set<string>(PERMISSION_ORDER);
  const granted = new Set<Permission>();
  const roles = new Set<Role>();
  for (const grant of grants) {
    roles.add(grant.role as Role);
    // A row whose permission is unknown to this build grants nothing (no silent widening).
    if (known.has(grant.permission)) granted.add(grant.permission as Permission);
  }
  const order = ["owner", "admin", "clinical_approver", "reviewer", "user"] as Role[];
  return {
    roles: order.filter((role) => roles.has(role)),
    permissions: PERMISSION_ORDER.filter((permission) => granted.has(permission)),
  };
}

export function hasPermission(perms: readonly Permission[], needed: Permission): boolean {
  return perms.includes(needed);
}

/** The exact records an invite acceptance writes for a role — one row per permission. */
export function grantRowsFor(role: Role): GrantRow[] {
  return permissionsFor([role]).map((permission) => ({ role, permission }));
}

export class PermissionDeniedError extends Error {
  constructor(readonly needed: Permission) {
    super(`permission required: ${needed}`);
    this.name = "PermissionDeniedError";
  }
}
