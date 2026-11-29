import { Module } from "@nestjs/common";
import { CLOCK, systemClock } from "../common/clock";
import { VersionsService } from "../versions/versions.service";
import { ReportController } from "./report.controller";
import { ReportService } from "./report.service";

/** The therapist report and its sharing (ARENA-011, contract 0.14.0-draft, D48). */
@Module({
  controllers: [ReportController],
  providers: [ReportService, VersionsService, { provide: CLOCK, useValue: systemClock }],
  exports: [ReportService],
})
export class ReportModule {}
