import { Global, Module } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { AuthController } from "./auth.controller";
import { SessionService } from "./session.service";
import { AuthMiddleware } from "./auth.middleware";
import { RateLimiter } from "./rate-limit";
import { AuditService } from "../audit/audit.service";

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, SessionService, AuthMiddleware, RateLimiter, AuditService],
  exports: [AuthService, SessionService, AuthMiddleware, RateLimiter, AuditService],
})
export class AuthModule {}
