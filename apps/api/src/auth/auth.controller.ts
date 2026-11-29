import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Me } from "@masaha/contracts";
import { AuthService } from "./auth.service";
import { AcceptInviteDto, LoginDto } from "./dto";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth-context";
import { SessionService } from "./session.service";
import { RateLimiter } from "./rate-limit";
import { ProblemError } from "../common/problem";
import { AuditService } from "../audit/audit.service";
import { CONFIG, type AppConfig } from "../config";

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Public: role and expiry only, never account data. */
  @Get("invites/:token")
  async peek(@Param("token") token: string) {
    return this.auth.peekInvite(token);
  }

  @Post("invites/:token/accept")
  async accept(
    @Param("token") token: string,
    @Body() body: AcceptInviteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Me> {
    if (
      !this.limiter.take(
        `invite:${req.ip}`,
        this.config.inviteRateLimit.windowMs,
        this.config.inviteRateLimit.max,
      )
    ) {
      throw ProblemError.tooMany();
    }
    const { accountId } = await this.auth.acceptInvite(token, body);
    await this.sessions.start(res, accountId);
    return this.auth.meFor(accountId);
  }

  @Post("auth/login")
  @HttpCode(200)
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Me> {
    if (
      !this.limiter.take(
        `login:${req.ip}`,
        this.config.loginRateLimit.windowMs,
        this.config.loginRateLimit.max,
      )
    ) {
      throw ProblemError.tooMany();
    }
    // A valid session already on the request (a guest's included) is what makes the guest claim
    // possible; the CSRF boundary for it is the middleware's (contract 0.9.0-draft, D37).
    const guestSession = (req as Request & { auth?: AuthContext }).auth;
    const result = await this.auth.login(body.email, body.password, guestSession);
    // The session row was created inside the login's transaction, under the account lock.
    this.sessions.writeCookies(
      res,
      result.session.token,
      result.session.csrf,
      result.session.expiresAt,
    );
    return this.auth.toMe(
      {
        id: result.accountId,
        name: result.name,
        email: result.email,
        emailVerifiedAt: result.emailVerifiedAt,
      },
      { roles: result.roles, permissions: result.permissions },
      result.pendingConsents,
    );
  }

  @Post("auth/logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const auth = (req as Request & { auth?: AuthContext }).auth;
    await this.sessions.end(req, res);
    if (auth) await this.audit.record("auth.logout", { accountId: auth.accountId });
  }

  @Get("me")
  @UseGuards(AuthGuard)
  async me(@CurrentAuth() auth: AuthContext): Promise<Me> {
    return this.auth.meFor(auth.accountId);
  }
}
