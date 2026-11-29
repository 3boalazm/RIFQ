import { Controller, Get, Inject, Query, Res, UseGuards } from "@nestjs/common";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import type { Response } from "express";
import { AuthGuard } from "../auth/auth-context";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { PrismaService } from "../db/prisma.service";
import { ProblemError } from "../common/problem";
@Controller("admin/comments")
@UseGuards(AuthGuard, PermissionGuard)
export class CommentExportController {
  constructor(
    private readonly db: PrismaService,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}
  @Get("export") @RequirePermission("content.approve") async export(
    @Query("assessmentVersionId") version: string | undefined,
    @Query("format") format: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (format && !["json", "csv"].includes(format))
      throw ProblemError.badRequest("unknown format");
    const rows = await this.db.reviewComment.findMany({
      where: version ? { assessmentVersionId: version } : {},
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        attemptId: true,
        assessmentVersionId: true,
        itemType: true,
        itemKey: true,
        bodyEnc: true,
        authorId: true,
        createdAt: true,
      },
    });
    const comments = rows.map(({ id, createdAt, bodyEnc, ...rest }) => ({
      commentId: id,
      ...rest,
      body: this.crypto.decrypt(bodyEnc),
      createdAt: createdAt.toISOString(),
    }));
    res.set("Cache-Control", "no-store");
    if (format !== "csv") return comments;
    const fields = [
      "commentId",
      "attemptId",
      "assessmentVersionId",
      "itemType",
      "itemKey",
      "body",
      "authorId",
      "createdAt",
    ] as const;
    const cell = (s: string) =>
      '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
    res.type("text/csv");
    return [
      fields.join(","),
      ...comments.map((row) => fields.map((k) => cell(row[k])).join(",")),
    ].join("\r\n");
  }
}
