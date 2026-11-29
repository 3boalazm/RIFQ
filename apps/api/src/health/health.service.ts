import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Health } from "@masaha/contracts";
import { participantServingIssues, type AssessmentVersionData } from "@masaha/assessment";
import { CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../db/prisma.service";
import { expectedMigrations } from "./migrations";
import { DeletionReconciler } from "../privacy/reconciler";

/**
 * Health per contract: `status`, `version` (from APP_VERSION) and, for readiness, whether the
 * applied migrations match this build.
 *
 * Readiness is a real probe (Compose healthchecks and deploy.sh depend on it):
 *  - `SELECT 1` against the database; if that fails the answer is 503 `not_ready`;
 *  - otherwise **every** migration directory this build ships must appear as a finished row of
 *    `_prisma_migrations`: nothing applied or anything missing → `pending`, all present → `match`.
 *    Anything but `match` is 503 — a build whose schema is older than its code cannot be trusted
 *    with the review, and the deploy sequence applies migrations before starting the api;
 *  - in participants mode only (`REVIEW_BUILD=false`, D36), the active published version must be
 *    able to serve the participant flow (`participantServingIssues`): `missing` or `incompatible`
 *    is 503. This is the upgrade check for an already-published legacy version (publication
 *    validates only new ones): deploy.sh waits on readiness, so the flow is never enabled on a
 *    version whose gate or stage names cannot be served. Attempts keep the version they pinned.
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly reconciler: DeletionReconciler,
  ) {}

  live(): Health {
    return { status: "ok", version: this.config.appVersion };
  }

  async ready(): Promise<Health> {
    const health = await this.dbReady();
    // Not ready while the deletion ledger is being reconciled (contract 0.15.1-draft).
    return this.reconciler.ready ? health : { ...health, status: "not_ready" };
  }

  private async dbReady(): Promise<Health> {
    const expected = expectedMigrations();
    // No migrations in this build (ticket 000 shipped none): nothing to compare against.
    if (expected.length === 0) {
      const reachable = await this.ping();
      return reachable
        ? { status: "ok", version: this.config.appVersion, migrations: "unknown" }
        : { status: "not_ready", version: this.config.appVersion, migrations: "unknown" };
    }

    try {
      // The whole ledger, not just the newest row (review finding 7). Comparing one row let a
      // database with a single finished migration look current while four were missing, and an
      // empty ledger report 200.
      const rows = await this.prisma.$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name
        FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      const applied = new Set(rows.map((row) => row.migration_name));
      const missing = expected.filter((migration) => !applied.has(migration));

      if (missing.length > 0) {
        // `pending` covers both "nothing applied" and "partly applied": the contract enum has no
        // third value (contracts/** is not ours to change), so the missing names go to the log.
        this.logger.warn(
          `readiness: ${missing.length} migration(s) not applied (${applied.size}/${expected.length}): ${missing.join(", ")}`,
        );
        return { status: "not_ready", version: this.config.appVersion, migrations: "pending" };
      }
      if (this.config.reviewBuild) {
        return { status: "ok", version: this.config.appVersion, migrations: "match" };
      }
      const assessment = await this.activeVersionServes();
      return {
        status: assessment === "compatible" ? "ok" : "not_ready",
        version: this.config.appVersion,
        migrations: "match",
        assessment,
      };
    } catch (error) {
      // The ledger itself is unreachable (missing table or no connection), so the applied state is
      // genuinely unknown — claiming "current" is a lie and "pending" would be a guess.
      this.logger.warn(`readiness probe failed: ${(error as Error).message}`);
      return { status: "not_ready", version: this.config.appVersion, migrations: "unknown" };
    }
  }

  /** Whether the active published version can serve the participant flow (participants mode). */
  private async activeVersionServes(): Promise<NonNullable<Health["assessment"]>> {
    const active = await this.prisma.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
      select: { id: true, payload: true },
    });
    if (!active) {
      this.logger.warn("readiness: no published assessment version (participants mode)");
      return "missing";
    }
    const issues = participantServingIssues(active.payload as unknown as AssessmentVersionData);
    if (issues.length > 0) {
      this.logger.warn(
        `readiness: active version ${active.id} cannot serve the participant flow: ${issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
      return "incompatible";
    }
    return "compatible";
  }

  private async ping(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.warn(`database unreachable: ${(error as Error).message}`);
      return false;
    }
  }
}
