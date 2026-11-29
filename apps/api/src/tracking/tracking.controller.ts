import {
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  Delete,
  Body,
  Query,
  HttpCode,
  UseGuards,
} from "@nestjs/common";
import type {
  TrackingOptions,
  TrackingSettings,
  CheckIn,
  CheckInList,
  LapseList,
  LapseRecorded,
  StreakSummary,
} from "@masaha/contracts";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { TrackingService } from "./tracking.service";

/**
 * The daily-tracking surface (ARENA-007, contract 0.10.0-draft /tracking block).
 *
 * Nine operations: getTrackingOptions, getTrackingSettings, putTrackingSettings, listCheckIns,
 * recordCheckIn, listLapses, recordLapse, deleteLapse, getStreakSummary.
 *
 * Every response carries `Cache-Control: no-store` (D36).
 */
@Controller("tracking")
@UseGuards(AuthGuard)
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Header("Cache-Control", "no-store")
  @Get("options")
  async getOptions(@CurrentAuth() auth: AuthContext): Promise<TrackingOptions> {
    return this.tracking.getOptions(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("settings")
  async getSettings(@CurrentAuth() auth: AuthContext): Promise<TrackingSettings> {
    return this.tracking.getSettings(auth);
  }

  @Header("Cache-Control", "no-store")
  @Put("settings")
  async putSettings(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<TrackingSettings> {
    return this.tracking.putSettings(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Get("check-ins")
  async listCheckIns(
    @CurrentAuth() auth: AuthContext,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ): Promise<CheckInList> {
    return this.tracking.listCheckIns(auth, from, to);
  }

  @Header("Cache-Control", "no-store")
  @Post("check-ins")
  async recordCheckIn(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<CheckIn> {
    return this.tracking.recordCheckIn(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Get("lapses")
  async listLapses(
    @CurrentAuth() auth: AuthContext,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ): Promise<LapseList> {
    return this.tracking.listLapses(auth, from, to);
  }

  @Header("Cache-Control", "no-store")
  @Post("lapses")
  async recordLapse(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<LapseRecorded> {
    return this.tracking.recordLapse(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Delete("lapses/:lapseId")
  @HttpCode(200)
  async deleteLapse(
    @CurrentAuth() auth: AuthContext,
    @Param("lapseId") lapseId: string,
  ): Promise<StreakSummary> {
    return this.tracking.deleteLapse(auth, lapseId);
  }

  @Header("Cache-Control", "no-store")
  @Get("streak")
  async getStreak(@CurrentAuth() auth: AuthContext): Promise<StreakSummary> {
    return this.tracking.getStreak(auth);
  }
}
