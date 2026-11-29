import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import {
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import type { InviteSummary, Role as ContractRole } from "@masaha/contracts";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { AuthService } from "../auth/auth.service";
import type { Role } from "../common/permissions";

class CreateInviteDto {
  @IsEmail()
  email!: string;

  @IsIn(["owner", "admin", "clinical_approver", "reviewer", "user"])
  role!: Role;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  expiresInDays?: number;
}

class ApproveDto {
  @IsString()
  @IsNotEmpty()
  assessmentVersionId!: string;

  @IsString()
  @IsNotEmpty()
  itemKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

@Controller()
@UseGuards(AuthGuard, PermissionGuard)
export class AdminController {
  constructor(private readonly auth: AuthService) {}

  @Post("admin/invites")
  @RequirePermission("invite.manage")
  async createInvite(@CurrentAuth() auth: AuthContext, @Body() dto: CreateInviteDto) {
    const invite = await this.auth.issueInvite(
      { accountId: auth.accountId, roles: auth.roles, permissions: auth.permissions },
      { email: dto.email, role: dto.role, expiresInDays: dto.expiresInDays ?? 7 },
    );
    return {
      inviteId: invite.inviteId,
      inviteUrl: invite.inviteUrl,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  @Get("admin/invites")
  @RequirePermission("invite.manage")
  async listInvites(): Promise<InviteSummary[]> {
    return this.auth.listInvites();
  }

  @Delete("admin/invites/:inviteId")
  @HttpCode(204)
  @RequirePermission("invite.manage")
  async revoke(
    @CurrentAuth() auth: AuthContext,
    @Param("inviteId") inviteId: string,
  ): Promise<void> {
    await this.auth.revokeInvite(auth.accountId, inviteId);
  }

  /**
   * Permission guard only for now: reviewers get 403 here, and an approver gets an explicit
   * "not implemented in this ticket" answer. Real approvals land in ARENA-004.
   */
  @Post("admin/approvals")
  @HttpCode(201)
  @RequirePermission("content.approve")
  async approve(@Body() _dto: ApproveDto): Promise<{ status: "not_implemented" }> {
    return { status: "not_implemented" };
  }

  /** Exposed for the web UI to decide whether to render the invites screen. */
  @Get("admin/me/permissions")
  async myPermissions(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ permissions: string[]; roles: ContractRole[] }> {
    return { permissions: [...auth.permissions], roles: auth.roles as ContractRole[] };
  }
}
