import { Module } from "@nestjs/common";
import { PathwayService } from "../review/pathway.service";
import { ResultService } from "../review/result.service";
import { VersionsService } from "../versions/versions.service";
import { DeletionService } from "./deletion.service";
import { ExportService } from "./export.service";
import { PrivacyController } from "./privacy.controller";

/** The privacy block of contract 0.15.0-draft (ARENA-012a): data export and account deletion. */
@Module({
  controllers: [PrivacyController],
  providers: [ExportService, DeletionService, ResultService, PathwayService, VersionsService],
})
export class PrivacyModule {}
