import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import type {
  ReportShare,
  ReportShareCreated,
  ReportShareList,
  TherapistReport,
} from "@masaha/contracts";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { renderReportPdf } from "./report-pdf";
import { ReportService } from "./report.service";

/**
 * The five session operations of contract 0.14.0-draft (therapist report and sharing). The two
 * shared reads have no session and are served before Nest's body parser (`shared-report.ts`).
 * Every response is no-store; the POST and DELETE pass the session CSRF check in the middleware.
 */
@Controller("participant/report")
@UseGuards(AuthGuard)
export class ReportController {
  constructor(private readonly reports: ReportService) {}

  @Header("Cache-Control", "no-store")
  @Get()
  getReport(@CurrentAuth() auth: AuthContext): Promise<TherapistReport> {
    return this.reports.getReport(auth);
  }

  @Header("Cache-Control", "no-store")
  @Header("Content-Type", "application/pdf")
  @Header("Content-Disposition", 'attachment; filename="report.pdf"')
  @Get("pdf")
  async getReportPdf(@CurrentAuth() auth: AuthContext): Promise<StreamableFile> {
    return new StreamableFile(renderReportPdf(await this.reports.getReport(auth)));
  }

  @Header("Cache-Control", "no-store")
  @Get("shares")
  listShares(@CurrentAuth() auth: AuthContext): Promise<ReportShareList> {
    return this.reports.listShares(auth);
  }

  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  @Post("shares")
  @HttpCode(201)
  createShare(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<ReportShareCreated> {
    return this.reports.createShare(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Delete("shares/:shareId")
  @HttpCode(200)
  revokeShare(
    @CurrentAuth() auth: AuthContext,
    @Param("shareId") shareId: string,
  ): Promise<ReportShare> {
    return this.reports.revokeShare(auth, shareId);
  }
}
