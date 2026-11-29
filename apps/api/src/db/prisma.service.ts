import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";

/**
 * Prisma client over a `pg` driver adapter (query compiler, no native query engine binary).
 * The API runtime role has DML only; DDL belongs to the one-shot `migrate` service.
 *
 * Every connection runs with `TimeZone=UTC`. The adapter sends a JavaScript Date without an offset,
 * so Postgres reads it in the SESSION time zone: on a server whose default is not UTC every
 * `timestamptz` the API writes (code expiry, resend cooldown, session expiry) would shift by the
 * offset. Pinning the session to UTC makes the API independent of the database's default
 * (found running the 006a suite on a Postgres whose TimeZone was Asia/Riyadh).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const { databaseUrl } = loadConfig();
    super({ adapter: new PrismaPg({ connectionString: databaseUrl, options: "-c TimeZone=UTC" }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log("prisma connected");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
