import { Module } from "@nestjs/common";
import { TrackingController } from "./tracking.controller";
import { TrackingService } from "./tracking.service";
import { VersionsService } from "../versions/versions.service";

/**
 * The daily-tracking module (ARENA-007). Reuses VersionsService for the active-version read
 * under the publication advisory lock, and AuditService (global) for the lapse-delete audit row.
 */
@Module({
  controllers: [TrackingController],
  providers: [TrackingService, VersionsService],
})
export class TrackingModule {}
