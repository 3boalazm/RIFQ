import { Body, Controller, Get, Header, Put, UseGuards } from "@nestjs/common";
import type { Insights, ReminderList, ReminderSettings } from "@masaha/contracts";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { InsightsService } from "./insights.service";

/**
 * Pattern insights and the in-app reminders (ARENA-010, contract 0.13.0-draft /insights block).
 *
 * Four operations: getInsights, listReminders, getReminderSettings, putReminderSettings. Every
 * response is `Cache-Control: no-store` (D36, inherited from /tracking), and the PUT is covered by
 * the session's CSRF check in the auth middleware like every other mutation.
 */
@Controller()
@UseGuards(AuthGuard)
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Header("Cache-Control", "no-store")
  @Get("insights")
  getInsights(@CurrentAuth() auth: AuthContext): Promise<Insights> {
    return this.insights.getInsights(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("reminders")
  listReminders(@CurrentAuth() auth: AuthContext): Promise<ReminderList> {
    return this.insights.listReminders(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("participant/reminder-settings")
  getReminderSettings(@CurrentAuth() auth: AuthContext): Promise<ReminderSettings> {
    return this.insights.getReminderSettings(auth);
  }

  @Header("Cache-Control", "no-store")
  @Put("participant/reminder-settings")
  putReminderSettings(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<ReminderSettings> {
    return this.insights.putReminderSettings(auth, body);
  }
}
