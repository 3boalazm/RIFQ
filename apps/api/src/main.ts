import "reflect-metadata";
import cookieParser from "cookie-parser";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module";
import { loadConfig } from "./config";
import { AuthMiddleware } from "./auth/auth.middleware";
import { ProblemFilter } from "./common/problem";
import { sharedReportHandler } from "./report/shared-report";
import { readinessGate } from "./privacy/readiness";
import { DeletionReconciler } from "./privacy/reconciler";
import { ReportService } from "./report/report.service";
import { securityHeaders } from "./common/security-headers";
import { encryptLegacyFields } from "./common/field-backfill";
import { FIELD_CRYPTO } from "./common/field-crypto";
import { PrismaService } from "./db/prisma.service";

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ["error", "warn", "log"],
  });
  // The contract serves the API under /api (D27: same subdomain, path prefix).
  app.setGlobalPrefix("api");
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  // Security headers first: every answer carries them, the readiness 503s included (ARENA-012b).
  app.use(securityHeaders());
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true }),
  );
  app.useGlobalFilters(new ProblemFilter());
  // The shared report reads (contract 0.14.0-draft) are served before the JSON parser and the session
  // middleware: their surface and address checks come before the body is parsed, they take no
  // session, and their body (the token) never reaches a generic parser or logger.
  // The readiness gate (contract 0.15.1-draft) runs before everything else, the shared reads included.
  app.use(readinessGate(() => app.get(DeletionReconciler)));
  app.use(sharedReportHandler(() => app.get(ReportService)));
  app.useBodyParser("json", { limit: "100kb" });

  // Session resolution + CSRF + consent gate run for every route.
  app.use((req: unknown, res: unknown, next: () => void) => {
    const middleware = app.get(AuthMiddleware);
    return middleware.use(req as never, res as never, next);
  });

  app.enableShutdownHooks();
  // ARENA-012b: before the API listens, the one-time encryption runs (if it has not yet) and the
  // configured key is checked against the stored data — a different key refuses to start, so the
  // API never reports ready, reads or writes with the wrong key.
  const encrypted = await encryptLegacyFields(app.get(PrismaService), app.get(FIELD_CRYPTO));
  const total = Object.values(encrypted).reduce((sum, n) => sum + n, 0);
  if (total > 0) console.log(`field encryption: encrypted ${total} stored values`);
  await app.listen(config.port, "0.0.0.0");
  console.log(`api listening on :${config.port} (version ${config.appVersion})`);
}

void bootstrap();
