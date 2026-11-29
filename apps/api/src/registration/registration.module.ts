import { Module } from "@nestjs/common";
import { RegistrationController } from "./registration.controller";
import { RegistrationService } from "./registration.service";

/**
 * Participant registration and the email gate (ARENA-006a, D37). Uses the global modules for
 * config, the database, the audit trail, sessions, the rate limiter and the guest-account lock.
 */
@Module({
  controllers: [RegistrationController],
  providers: [RegistrationService],
})
export class RegistrationModule {}
