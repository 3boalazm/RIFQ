import { Body, Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import type { ConsentText } from "@masaha/contracts";
import { ConsentsService } from "./consents.service";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { ConsentDto } from "../auth/dto";

@Controller("consents")
@UseGuards(AuthGuard)
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get("current")
  async current(@CurrentAuth() auth: AuthContext): Promise<ConsentText[]> {
    return this.consents.current(auth.roles);
  }

  @Post()
  @HttpCode(201)
  async accept(
    @CurrentAuth() auth: AuthContext,
    @Body() body: ConsentDto,
  ): Promise<{ recorded: true }> {
    await this.consents.accept(auth, body);
    return { recorded: true };
  }
}
