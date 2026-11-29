import { Module } from "@nestjs/common";
import { ConfigModule } from "./config.module";
import { DbModule } from "./db/db.module";
import { GuestLockModule } from "./common/guest-lock";
import { AuthModule } from "./auth/auth.module";
import { ConsentsModule } from "./consents/consents.module";
import { ReviewModule } from "./review/review.module";
import { ParticipantModule } from "./participant/participant.module";
import { RegistrationModule } from "./registration/registration.module";
import { AdminModule } from "./admin/admin.module";
import { HealthModule } from "./health/health.module";
import { TrackingModule } from "./tracking/tracking.module";
import { ExercisesModule } from "./exercises/exercises.module";
import { LibraryModule } from "./library/library.module";
import { InsightsModule } from "./insights/insights.module";
import { ReportModule } from "./report/report.module";
import { PrivacyModule } from "./privacy/privacy.module";
import { DeletionLedgerModule } from "./privacy/deletion-ledger.module";

@Module({
  imports: [
    ConfigModule,
    DbModule,
    GuestLockModule,
    AuthModule,
    ConsentsModule,
    ReviewModule,
    ParticipantModule,
    RegistrationModule,
    AdminModule,
    HealthModule,
    TrackingModule,
    ExercisesModule,
    LibraryModule,
    InsightsModule,
    ReportModule,
    DeletionLedgerModule,
    PrivacyModule,
  ],
})
export class AppModule {}
