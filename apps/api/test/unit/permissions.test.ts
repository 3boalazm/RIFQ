import { describe, expect, it } from "vitest";
import {
  INVITABLE_BY_ROLE,
  NEVER_INVITABLE,
  ROLE_PERMISSIONS,
  accessFromGrants,
  grantRowsFor,
  hasPermission,
  permissionsFor,
  type Permission,
  type Role,
} from "../../src/common/permissions";

const ALL_ROLES: Role[] = ["owner", "admin", "clinical_approver", "reviewer", "user"];
const ALL_PERMISSIONS: Permission[] = [
  "review.comment",
  "content.approve",
  "content.publish",
  "invite.manage",
  "role.grant.clinical",
];

describe("permission catalogue", () => {
  it("declares exactly the five contract permissions", () => {
    expect(ALL_PERMISSIONS).toHaveLength(5);
    expect(new Set(Object.values(ROLE_PERMISSIONS).flat())).toEqual(new Set(ALL_PERMISSIONS));
  });
});

describe("role → permission matrix (D25-2: no permission is implied by another)", () => {
  it("matches the contract exactly for every role", () => {
    const table = Object.fromEntries(ALL_ROLES.map((role) => [role, permissionsFor([role])]));
    expect(table).toEqual({
      owner: [
        "review.comment",
        "content.approve",
        "content.publish",
        "invite.manage",
        "role.grant.clinical",
      ],
      admin: ["content.publish", "invite.manage"],
      clinical_approver: ["content.approve"],
      reviewer: ["review.comment"],
      user: [],
    });
  });

  it("never grants a permission that is not declared for the role", () => {
    for (const role of ALL_ROLES) {
      for (const permission of permissionsFor([role])) {
        expect(ROLE_PERMISSIONS[role]).toContain(permission);
      }
    }
  });

  it("keeps the five permissions independent: no role with one also gets the sensitive pair by accident", () => {
    expect(permissionsFor(["reviewer"])).not.toContain("content.approve");
    expect(permissionsFor(["clinical_approver"])).not.toContain("content.publish");
    expect(permissionsFor(["clinical_approver"])).not.toContain("review.comment");
    expect(permissionsFor(["admin"])).not.toContain("content.approve");
    expect(permissionsFor(["admin"])).not.toContain("role.grant.clinical");
    expect(permissionsFor(["reviewer"])).not.toContain("invite.manage");
  });

  it("unions roles and de-duplicates deterministically", () => {
    expect(permissionsFor(["admin", "reviewer"])).toEqual([
      "review.comment",
      "content.publish",
      "invite.manage",
    ]);
    expect(permissionsFor(["reviewer", "reviewer"])).toEqual(["review.comment"]);
  });

  it("hasPermission is strict", () => {
    expect(hasPermission(permissionsFor(["reviewer"]), "review.comment")).toBe(true);
    expect(hasPermission(permissionsFor(["reviewer"]), "content.approve")).toBe(false);
    expect(hasPermission([], "review.comment")).toBe(false);
  });
});

describe("invite grant matrix (data-model §7)", () => {
  it("admin may invite reviewers only; owner may invite clinical roles; nobody invites owner/user", () => {
    expect(INVITABLE_BY_ROLE.admin).toEqual(["reviewer"]);
    expect(INVITABLE_BY_ROLE.owner).toEqual(["admin", "clinical_approver", "reviewer"]);
    expect(INVITABLE_BY_ROLE.clinical_approver).toEqual([]);
    expect(INVITABLE_BY_ROLE.reviewer).toEqual([]);
    expect(INVITABLE_BY_ROLE.user).toEqual([]);
    expect(NEVER_INVITABLE).toEqual(["owner", "user"]);
  });

  it("no role can invite itself into a higher privilege level", () => {
    for (const role of ALL_ROLES) {
      for (const invitable of INVITABLE_BY_ROLE[role]) {
        expect(NEVER_INVITABLE).not.toContain(invitable);
      }
    }
  });
});

describe("effective permissions come from grant rows (review finding 1)", () => {
  it("uses the rows, not the role name", () => {
    const access = accessFromGrants([{ role: "admin", permission: "invite.manage" }]);
    expect(access).toEqual({ roles: ["admin"], permissions: ["invite.manage"] });
  });

  it("drops a permission whose row was revoked, even with a sibling row left", () => {
    // This is the bug: `owner` maps to five permissions, so re-deriving from the role would keep
    // giving back `role.grant.clinical` after its row was revoked.
    const rows = grantRowsFor("owner").filter((row) => row.permission !== "role.grant.clinical");
    const access = accessFromGrants(rows);
    expect(access.permissions).not.toContain("role.grant.clinical");
    expect(access.permissions).toContain("invite.manage");
    expect(access.permissions.length).toBe(permissionsFor(["owner"]).length - 1);
  });

  it("orders roles and permissions deterministically", () => {
    const access = accessFromGrants([
      { role: "reviewer", permission: "review.comment" },
      { role: "admin", permission: "content.publish" },
      { role: "admin", permission: "invite.manage" },
    ]);
    expect(access.roles).toEqual(["admin", "reviewer"]);
    expect(access.permissions).toEqual(["review.comment", "content.publish", "invite.manage"]);
  });

  it("grants nothing for a permission this build does not know", () => {
    expect(accessFromGrants([{ role: "admin", permission: "future.permission" }]).permissions).toEqual(
      [],
    );
  });

  it("writes exactly one row per permission for a role", () => {
    expect(grantRowsFor("reviewer")).toEqual([{ role: "reviewer", permission: "review.comment" }]);
    expect(grantRowsFor("owner").map((row) => row.permission)).toEqual(permissionsFor(["owner"]));
  });
});
