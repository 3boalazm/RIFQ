import { Body, Controller, Get, Header, HttpCode, Post, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { components } from "@masaha/contracts";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { SessionService } from "../auth/session.service";
import { DeletionService } from "./deletion.service";
import { ExportService } from "./export.service";

/**
 * exportMyData (contract 0.15.0-draft, privacy block): a no-store JSON attachment. The
 * Content-Disposition is set only once the export is built, so a refusal is never an attachment.
 */
@Controller("participant")
@UseGuards(AuthGuard)
export class PrivacyController {
  constructor(
    private readonly exports: ExportService,
    private readonly deletions: DeletionService,
    private readonly sessions: SessionService,
  ) {}

  @Header("Cache-Control", "no-store")
  @Get("data-export")
  async exportMyData(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<components["schemas"]["DataExport"]> {
    const body = await this.exports.export(auth);
    res.setHeader("Content-Disposition", 'attachment; filename="export.json"');
    return body;
  }

  /** deleteMyAccount (contract 0.15.1-draft): 204 with the session and CSRF cookies cleared. */
  @Header("Cache-Control", "no-store")
  @Post("account/delete")
  @HttpCode(204)
  async deleteMyAccount(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.deletions.delete(auth, body);
    this.sessions.clearCookies(res);
  }
}
