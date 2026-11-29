import { Module } from "@nestjs/common";
import { CLOCK, systemClock } from "../common/clock";
import { VersionsService } from "../versions/versions.service";
import { InsightsController } from "./insights.controller";
import { InsightsService } from "./insights.service";

/**
 * Pattern insights and the in-app reminders (ARENA-010). Reuses VersionsService for the active
 * version (the trigger title) and the records' own versions (the fallback title). The clock is a
 * provider so the DST tests can stand on a change day.
 */
@Module({
  controllers: [InsightsController],
  providers: [InsightsService, VersionsService, { provide: CLOCK, useValue: systemClock }],
})
export class InsightsModule {}
