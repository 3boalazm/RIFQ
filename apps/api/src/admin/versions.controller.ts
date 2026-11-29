import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Query,
  Param,
  Post,
  Put,
  Res,
  UseGuards,
} from "@nestjs/common";
import { IsBoolean, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from "class-validator";
import type { Response } from "express";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { PermissionGuard, RequireAnyPermission, RequirePermission } from "../auth/permission.guard";
import { LifecycleService } from "../versions/lifecycle.service";
class DocumentDto {
  @IsObject() payload!: Record<string, unknown>;
}
class CreateDto extends DocumentDto {
  @IsString() @IsNotEmpty() versionId!: string;
  @IsString() @IsNotEmpty() basedOnVersionId!: string;
}
class ApprovalDto {
  @IsBoolean() approved!: boolean;
  @IsString() @IsNotEmpty() itemHash!: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
const Read = () => RequireAnyPermission("content.approve", "content.publish");
@Controller("admin/versions")
@UseGuards(AuthGuard, PermissionGuard)
export class VersionsController {
  constructor(private readonly versions: LifecycleService) {}
  @Get() @Read() list() {
    return this.versions.list();
  }
  @Post() @RequirePermission("content.approve") create(@Body() b: CreateDto) {
    return this.versions.create(b.versionId, b.basedOnVersionId, b.payload);
  }
  @Get(":id") @Read() detail(@Param("id") id: string) {
    return this.versions.detail(id);
  }
  @Get(":id/payload") @Read() async payload(
    @Param("id") id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const doc = await this.versions.payload(id);
    res.set("ETag", `"${doc.contentHash}"`);
    return doc;
  }
  @Put(":id/payload") @RequirePermission("content.approve") replace(
    @Param("id") id: string,
    @Headers("if-match") match: string | undefined,
    @Body() b: DocumentDto,
  ) {
    return this.versions.replace(id, b.payload, match);
  }
  @Get(":id/diff") @Read() diff(@Param("id") id: string, @Query("against") against: string) {
    return this.versions.diff(id, against);
  }
  @Post(":id/validate") @HttpCode(200) @Read() validate(@Param("id") id: string) {
    return this.versions.validate(id);
  }
  @Post(":id/publish") @HttpCode(200) @RequirePermission("content.publish") publish(
    @Param("id") id: string,
    @Headers("if-match") match: string | undefined,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.versions.publish(id, match, auth.accountId);
  }
  @Put(":id/approvals/:key") @RequirePermission("content.approve") approve(
    @Param("id") id: string,
    @Param("key") key: string,
    @Body() b: ApprovalDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.versions.approve(id, key, b.itemHash, b.approved, auth.accountId, b.note);
  }
}
