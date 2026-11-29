import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { HealthService } from "./health.service";

@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Never touches the database. */
  @Get("live")
  live() {
    return this.health.live();
  }

  /** 503 with the same shape when the DB or the applied migrations are not ready. */
  @Get("ready")
  async ready(@Res({ passthrough: true }) res: Response) {
    const health = await this.health.ready();
    res.status(health.status === "ok" ? 200 : 503);
    return health;
  }
}
