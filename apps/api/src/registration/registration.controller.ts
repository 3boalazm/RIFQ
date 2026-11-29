import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import type { Me } from "@masaha/contracts";
import { RegistrationService } from "./registration.service";
import { SessionService } from "../auth/session.service";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";

/**
 * The participant registration surface (ARENA-006a, contract 0.9.0-draft, D37).
 *
 * `startGuestSession` is open (no session required): it creates the guest. The remaining
 * operations are for a guest holding a session — a 401 otherwise. Mutating requests still carry
 * the CSRF header of their session (the middleware enforces it globally).
 */
@Controller("auth/participant")
export class RegistrationController {
  constructor(
    private readonly registration: RegistrationService,
    private readonly sessions: SessionService,
  ) {}

  @Post("guest")
  async startGuest(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Me> {
    const auth = (req as Request & { auth?: AuthContext }).auth;
    const { status, body } = await this.registration.startGuest(auth, req.ip ?? "", res);
    res.status(status);
    return body;
  }

  @UseGuards(AuthGuard)
  @Post("register")
  @HttpCode(202)
  async register(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @Req() req: Request) {
    return this.registration.register(auth, body, req.ip ?? "");
  }

  @UseGuards(AuthGuard)
  @Post("verify")
  @HttpCode(200)
  async verify(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Me> {
    const { me, rotated } = await this.registration.verify(auth, body);
    this.sessions.writeCookies(res, rotated.token, rotated.csrf, rotated.expiresAt);
    return me;
  }

  @UseGuards(AuthGuard)
  @Post("resend")
  @HttpCode(202)
  async resend(@CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.registration.resend(auth, req.ip ?? "");
  }
}
