import type { Prisma } from "@prisma/client";
import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../db/prisma.service";
import { CONFIG, type AppConfig } from "../config";
import { seedVersionList, type SeedOutcome } from "../cli/version-seed";

export interface VersionRef {
  id: string;
  contentHash: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class VersionsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** The active version is a single published pointer per environment. */
  async active(): Promise<VersionRef> {
    return this.activeIn(this.prisma);
  }

  /** The active version, read through the caller's transaction (publication-lock writes). */
  async activeIn(db: Prisma.TransactionClient | PrismaService): Promise<VersionRef> {
    const version = await db.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
    });
    if (!version) throw new Error("no published assessment version — run the version seed");
    return {
      id: version.id,
      contentHash: version.contentHash,
      payload: version.payload as Record<string, unknown>,
    };
  }

  /** Seeds v0 and its immutable successor according to the environment's upgrade policy. */
  async seed(): Promise<SeedOutcome> {
    return seedVersionList(this.prisma, this.config.reviewBuild);
  }

  async byId(id: string): Promise<VersionRef | null> {
    return this.byIdIn(this.prisma, id);
  }

  /** A version by id, read through the caller's transaction (no second pool connection). */
  async byIdIn(
    db: Prisma.TransactionClient | PrismaService,
    id: string,
  ): Promise<VersionRef | null> {
    const version = await db.assessmentVersion.findUnique({ where: { id } });
    if (!version) return null;
    return {
      id: version.id,
      contentHash: version.contentHash,
      payload: version.payload as Record<string, unknown>,
    };
  }
}
